// 第3版で足した機能の試験（Issue #2・#5・#6）
import { describe, expect, it } from "vitest";
import { api, call, callOk, countMessages, fetchWorker, insertRaw, makeAgent, mcp, testEnv } from "./helpers";

const utc = (s: string) => new Date(s).toISOString();

/** occurred_at を補わずに append を呼ぶ */
async function rawAppend(token: string, args: unknown) {
  const res = await mcp(token, "tools/call", { name: "append", arguments: args });
  const body = (await res.json()) as any;
  return { isError: !!body.result.isError, data: body.result.structuredContent };
}

/** 過去の時刻・venue を持つ生ログを直接入れる（遅れて届いた投稿の試験用） */
async function insertTimed(agentId: string, rows: { received_at: string; occurred_at?: string; body: string; venue?: string }[]) {
  const batchId = `t_v3_${crypto.randomUUID()}`;
  await testEnv.DB.prepare("INSERT INTO batches (id, posted_by, received_at) VALUES (?, ?, ?)").bind(batchId, agentId, rows[0].received_at).run();
  const seqs: number[] = [];
  for (const r of rows) {
    const res = await testEnv.DB.prepare(
      "INSERT INTO messages (posted_by, received_at, occurred_at, venue, speaker, body, batch_id) VALUES (?, ?, ?, ?, 'agent', ?, ?)",
    )
      .bind(agentId, r.received_at, r.occurred_at ?? null, r.venue ?? null, r.body, batchId)
      .run();
    seqs.push(Number(res.meta.last_row_id));
  }
  return seqs;
}

describe("append：話した時刻・venue・source_ref", () => {
  it("occurred_at がないと occurred_at_required で、何も書かない", async () => {
    const a = await makeAgent();
    const before = await countMessages();
    const r = await rawAppend(a.token, { messages: [{ speaker: "human", body: "時刻なし" }] });
    expect(r.isError).toBe(true);
    expect(r.data.error.code).toBe("occurred_at_required");
    expect(await countMessages()).toBe(before);
  });

  it("venue は append 全体の既定値と、メッセージごとの上書きで付く", async () => {
    const a = await makeAgent("muse-v", "Muse");
    const r = await callOk(a.token, "append", {
      venue: "Muse / 執筆サイドチャット",
      messages: [
        { speaker: "human", body: "中継した著者の発言" },
        { speaker: "agent", body: "Muse の返事" },
        { speaker: "agent", body: "別の会話から", venue: "Muse / 一次資料" },
      ],
    });
    const rd = await callOk(a.token, "read", { since: String(r.first_seq - 1) });
    expect(rd.messages.map((m: any) => m.venue)).toEqual(["Muse / 執筆サイドチャット", "Muse / 執筆サイドチャット", "Muse / 一次資料"]);
    const bad = await call(a.token, "append", { venue: "あ".repeat(81), messages: [{ speaker: "human", body: "x" }] });
    expect(bad.data.error.code).toBe("invalid_venue");
  });

  it("同じ投稿者の同じ source_ref は書かずに飛ばし、既存の seq を返す", async () => {
    const a = await makeAgent();
    const first = await callOk(a.token, "append", {
      messages: [
        { speaker: "human", body: "一つ目", source_ref: "chat1:0900" },
        { speaker: "agent", body: "二つ目", source_ref: "chat1:0901" },
      ],
    });
    expect(first.duplicates).toEqual([]);
    expect(first.seqs).toEqual([first.first_seq, first.last_seq]);

    const before = await countMessages();
    const again = await callOk(a.token, "append", {
      messages: [
        { speaker: "agent", body: "二つ目", source_ref: "chat1:0901" },
        { speaker: "human", body: "三つ目", source_ref: "chat1:0902" },
      ],
    });
    expect(await countMessages()).toBe(before + 1);
    expect(again.duplicates).toEqual([{ index: 0, source_ref: "chat1:0901", seq: first.last_seq }]);
    expect(again.seqs[0]).toBe(first.last_seq);
    expect(again.first_seq).toBe(again.last_seq);
    expect(again.seqs[1]).toBe(again.first_seq);

    // 全部が重複なら、何も書かない
    const allDup = await callOk(a.token, "append", { messages: [{ speaker: "human", body: "一つ目", source_ref: "chat1:0900" }] });
    expect(allDup.first_seq).toBeNull();
    expect(allDup.seqs).toEqual([first.first_seq]);
    expect(await countMessages()).toBe(before + 1);

    // 投稿者が違えば別のもの
    const b = await makeAgent();
    const other = await callOk(b.token, "append", { messages: [{ speaker: "human", body: "一つ目", source_ref: "chat1:0900" }] });
    expect(other.duplicates).toEqual([]);

    // 一つの append の中の重複は入力の誤り
    const inBatch = await call(a.token, "append", {
      messages: [
        { speaker: "human", body: "x", source_ref: "dup" },
        { speaker: "human", body: "y", source_ref: "dup" },
      ],
    });
    expect(inBatch.data.error.code).toBe("duplicate_source_ref");
  });
});

describe("read：digest と occurred_range、遅れて届いた投稿", () => {
  it("detail: digest は全部のメッセージを、本文の代わりに冒頭の抜粋で返す", async () => {
    const a = await makeAgent();
    const long = "あ".repeat(100) + "\n\n" + "い".repeat(100);
    const r = await callOk(a.token, "append", {
      messages: [
        { speaker: "human", body: "短い本文", heading: "見出し" },
        { speaker: "agent", body: long },
      ],
    });
    const rd = await callOk(a.token, "read", { since: String(r.first_seq - 1), detail: "digest" });
    expect(rd.messages).toHaveLength(2);
    expect(rd.messages[0]).toMatchObject({ heading: "見出し", excerpt: "短い本文" });
    expect(rd.messages[0].body).toBeUndefined();
    expect(Array.from(rd.messages[1].excerpt as string)).toHaveLength(141);
    expect(rd.messages[1].excerpt).toMatch(/^あ+ い+…$/);
  });

  it("occurred_range は話した時刻で絞り、遅れて届いた投稿も since の差分で見落とさない", async () => {
    const a = await makeAgent();
    const seqs = await insertTimed(a.id, [
      { received_at: utc("2003-05-01T09:30:00+09:00"), occurred_at: utc("2003-05-01T09:30:00+09:00"), body: "9:30 の会話" },
      // 9:10 に話した分が 10:00 に届いた
      { received_at: utc("2003-05-01T10:00:00+09:00"), occurred_at: utc("2003-05-01T09:10:00+09:00"), body: "9:10 の会話" },
      // 23:50 に話した分が翌日 00:05 に届いた
      { received_at: utc("2003-05-02T00:05:00+09:00"), occurred_at: utc("2003-05-01T23:50:00+09:00"), body: "23:50 の会話" },
    ]);
    const day = { from: "2003-05-01T00:00:00+09:00", to: "2003-05-02T00:00:00+09:00" };
    const byOccurred = await callOk(a.token, "read", { occurred_range: day });
    expect(byOccurred.messages.map((m: any) => m.seq)).toEqual(seqs);
    expect(byOccurred.next_cursor).toBe(String(seqs[2]));
    const byReceived = await callOk(a.token, "read", { range: day });
    expect(byReceived.messages.map((m: any) => m.seq)).toEqual(seqs.slice(0, 2));
    // since と組み合わせると、その範囲の続きだけ
    const tail = await callOk(a.token, "read", { occurred_range: day, since: String(seqs[0]) });
    expect(tail.messages.map((m: any) => m.seq)).toEqual(seqs.slice(1));
  });
});

describe("peek", () => {
  it("本文なしで、最新の seq・自分以外の新着・投稿者と venue ごとの最新を返す", async () => {
    const me = await makeAgent("peek-me");
    const other = await makeAgent("peek-other");
    const mine = await callOk(me.token, "append", { venue: "Duet / テスト", messages: [{ speaker: "agent", body: "自分の投稿" }] });
    const p0 = await callOk(me.token, "peek", {});
    expect(p0.since).toBe(mine.last_seq);
    expect(p0.has_new).toBe(false);
    const theirs = await callOk(other.token, "append", { venue: "Muse / 執筆", messages: [{ speaker: "agent", body: "a" }, { speaker: "agent", body: "b" }] });
    const p1 = await callOk(me.token, "peek", {});
    expect(p1).toMatchObject({ head_seq: theirs.last_seq, has_new: true, new_count: 2 });
    expect(p1.by_agent.find((x: any) => x.posted_by === "peek-other").last_seq).toBe(theirs.last_seq);
    expect(p1.by_venue.find((x: any) => x.venue === "Duet / テスト").last_seq).toBe(mine.last_seq);
    const p2 = await callOk(me.token, "peek", { since: String(theirs.last_seq) });
    expect(p2.has_new).toBe(false);
    expect(p1.messages).toBeUndefined();

    const http = await api(me.token, `/api/peek?since=${mine.last_seq}`);
    expect(http.status).toBe(200);
    expect(((await http.json()) as any).new_count).toBe(2);
  });
});

describe("search（エージェント専用の全文検索）", () => {
  it("空白で区切った語をすべて含むものを新しい順に返し、畳まれた本文の続きも探す", async () => {
    const a = await makeAgent();
    const r = await callOk(a.token, "append", {
      messages: [
        { speaker: "human", body: "OAuth のコネクタは KV に置くことにした" },
        { speaker: "agent", body: "oauth の件、了解です。KV の作成は Mac で行います" },
        { speaker: "human", body: "関係のない話" },
        { speaker: "agent", body: "前置き。".repeat(600) + "ここで zebra-紫陽花 という語が出る" },
      ],
    });
    const hit = await callOk(a.token, "search", { query: "oauth KV" });
    const seqs = hit.matches.map((m: any) => m.seq);
    expect(seqs).toEqual([r.first_seq + 1, r.first_seq]);
    expect(hit.matches[0].snippet).toContain("oauth");
    expect(hit.matches[0].matched_in).toBe("body");

    const folded = await callOk(a.token, "search", { query: "zebra-紫陽花" });
    expect(folded.matches.map((m: any) => m.seq)).toEqual([r.last_seq]);
    expect(folded.matches[0].matched_in).toBe("blob");
    expect(folded.matches[0].snippet).toContain("zebra-紫陽花");

    const paged = await callOk(a.token, "search", { query: "KV", limit: 1 });
    expect(paged.has_more).toBe(true);
    const next = await callOk(a.token, "search", { query: "KV", limit: 1, before: paged.next_before });
    expect(next.matches[0].seq).toBe(r.first_seq);

    // % と _ は文字どおりに探す
    const p = await callOk(a.token, "append", { messages: [{ speaker: "agent", body: "進み具合 qq100% です" }, { speaker: "agent", body: "qq100x と qq1_0" }] });
    const pct = await callOk(a.token, "search", { query: "qq100%" });
    expect(pct.matches.map((m: any) => m.seq)).toEqual([p.first_seq]);
    const under = await callOk(a.token, "search", { query: "qq1_0" });
    expect(under.matches.map((m: any) => m.seq)).toEqual([p.last_seq]);

    const bad = await call(a.token, "search", { query: "  " });
    expect(bad.data.error.code).toBe("invalid_query");
  });

  it("scope: confirmed は各ラベルの最新の確定版を探す。素の HTTP には置かない", async () => {
    const a = await makeAgent();
    const [s] = await insertRaw(a.id, [{ received_at: utc("2003-06-01T10:00:00+09:00"), body: "生ログの言葉 platypus" }]);
    const range = { from: "2003-06-01T00:00:00+09:00", to: "2003-06-02T00:00:00+09:00" };
    await callOk(a.token, "confirm", { label: "2003-06-01", range, messages: [{ seq: s, speaker: "human", body: "第1版 platypus" }] });
    await callOk(a.token, "confirm", { label: "2003-06-01", range, messages: [{ seq: s, speaker: "human", body: "第2版 platypus" }] });
    const found = await callOk(a.token, "search", { query: "platypus", scope: "confirmed" });
    expect(found.matches).toHaveLength(1);
    expect(found.matches[0]).toMatchObject({ seq: s, label: "2003-06-01", version: 2 });
    expect(found.matches[0].snippet).toContain("第2版");
    expect((await api(a.token, "/api/search?query=platypus")).status).toBe(404);
  });
});

describe("confirm：話した時刻の範囲、head_seq、要点まとめと全体メモリ", () => {
  it("範囲は話した時刻で切り、確定後に届いたその日の分は late_count と read で分かる", async () => {
    const a = await makeAgent();
    const range = { from: "2004-01-01T00:00:00+09:00", to: "2004-01-02T00:00:00+09:00" };
    const seqs = await insertTimed(a.id, [
      { received_at: utc("2004-01-01T20:00:00+09:00"), occurred_at: utc("2004-01-01T20:00:00+09:00"), body: "夜の会話" },
      { received_at: utc("2004-01-02T00:05:00+09:00"), occurred_at: utc("2004-01-01T23:50:00+09:00"), body: "日をまたいで届いた" },
      { received_at: utc("2004-01-02T08:00:00+09:00"), occurred_at: utc("2004-01-02T08:00:00+09:00"), body: "翌朝の会話" },
    ]);
    const msgs = seqs.slice(0, 2).map((seq) => ({ seq, speaker: "agent", body: "確定" }));
    const c = await callOk(a.token, "confirm", {
      label: "2004-01-01",
      range,
      messages: msgs,
      summary: "- 夜に話した",
      global_memory: "# 全体メモリ\n2004-01-01 の分まで反映",
    });
    expect(c.head_seq).toBeGreaterThanOrEqual(seqs[2]);

    // 確定後に、その日の 22:00 の分が届いた
    const late = await callOk(a.token, "append", { messages: [{ speaker: "human", body: "遅れて届いた", occurred_at: "2004-01-01T22:00:00+09:00" }] });
    const list = await callOk(a.token, "read_confirmed", {});
    const item = list.confirmed.find((x: any) => x.label === "2004-01-01");
    expect(item).toMatchObject({ head_seq: c.head_seq, late_count: 1, summary: "- 夜に話した", has_global_memory: true });
    const rd = await callOk(a.token, "read", { occurred_range: range, since: String(c.head_seq) });
    expect(rd.messages.map((m: any) => m.seq)).toEqual([late.first_seq]);

    // 今の head で照らすので、届いた分を含めないと seq_mismatch
    const again = await call(a.token, "confirm", { label: "2004-01-01", range, messages: msgs });
    expect(again.data.error.details.missing).toEqual([late.first_seq]);

    const meta = await callOk(a.token, "read_confirmed", { label: "2004-01-01", detail: "meta" });
    expect(meta.messages).toEqual([]);
    expect(meta.summary).toBe("- 夜に話した");
    expect(meta.global_memory).toContain("全体メモリ");
    const full = await callOk(a.token, "read_confirmed", { label: "2004-01-01" });
    expect(full.messages).toHaveLength(2);
    expect(full.global_memory).toContain("全体メモリ");
  });

  it("今の全体メモリは、範囲の終わりが一番新しい確定版のもの", async () => {
    const a = await makeAgent();
    const day = (d: number) => ({ from: `2005-02-0${d}T00:00:00+09:00`, to: `2005-02-0${d + 1}T00:00:00+09:00` });
    // 2 日目を先に確定し、あとで忘れていた 1 日目を確定する
    await callOk(a.token, "confirm", { label: "2005-02-02", range: day(2), messages: [], global_memory: "2 日目まで" });
    await callOk(a.token, "confirm", { label: "2005-02-01", range: day(1), messages: [], global_memory: "1 日目まで" });
    const list = await callOk(a.token, "read_confirmed", {});
    expect(list.current_global_memory).toMatchObject({ label: "2005-02-02", version: 1 });
    expect(list.current_global_memory.global_memory).toBeUndefined();

    const tooLong = await call(a.token, "confirm", { label: "x", range: day(3), messages: [], summary: "あ".repeat(8001) });
    expect(tooLong.data.error.code).toBe("summary_too_large");
  });
});

describe("閲覧ページ：話した時刻の順、2つの表示モード", () => {
  it("遅れて届いた投稿は時刻の位置に並び、venue と話した時刻を添える", async () => {
    const a = await makeAgent("view-v3", "Muse");
    await insertTimed(a.id, [
      { received_at: utc("2099-01-01T09:30:00+09:00"), occurred_at: utc("2099-01-01T09:30:00+09:00"), body: "VIEW-B 9:30", venue: "Duet / 執筆環境" },
      { received_at: utc("2099-01-01T10:00:00+09:00"), occurred_at: utc("2099-01-01T09:10:00+09:00"), body: "VIEW-A 9:10", venue: "Muse / 執筆" },
    ]);
    const html = await (await fetchWorker("/view")).text();
    expect(html.indexOf("VIEW-A 9:10")).toBeLessThan(html.indexOf("VIEW-B 9:30"));
    expect(html).toContain('data-venue="Muse / 執筆"');
    expect(html).toContain('<span class="venue">Muse / 執筆</span>');
    expect(html).toContain('datetime="2099-01-01T00:10:00.000Z"');
    expect(html).toContain("届いた");
    expect(html).toContain('class="modes"');
    // 表示の切り替えはヘッダーの中にあり、今の表示に印が付く
    const header = html.slice(html.indexOf('<header class="top">'), html.indexOf("</header>"));
    expect(header).toContain('class="modes"');
    expect(header).toMatch(/data-mode="single" aria-current="page"/);
    expect(header).not.toMatch(/data-mode="columns" aria-current/);
    expect(html).toContain('data-posted-by="');
    // 人の検索画面は作らない（SPEC 追記40）
    expect(html).not.toMatch(/<input|<form|type="search"/i);
  });

  it("会話ごとの列のモードと、at= での読み返し", async () => {
    const a = await makeAgent();
    const r = await callOk(a.token, "append", {
      venue: "Duet / 列",
      messages: [
        { speaker: "agent", body: "COL-1", occurred_at: "2098-01-01T00:00:00Z" },
        { speaker: "agent", body: "COL-2", occurred_at: "2098-01-01T00:01:00Z" },
      ],
    });
    const cols = await (await fetchWorker("/view?mode=columns")).text();
    expect(cols).toContain('class="flow columns"');
    expect(cols).toContain('id="venues"');
    expect(cols).toContain('data-mode="columns"');
    expect(cols).toMatch(/data-mode="columns" aria-current="page"/);
    const at = await (await fetchWorker(`/view?at=${r.first_seq}`)).text();
    expect(at).toContain("COL-1");
    expect(at).not.toContain(">COL-2<");
    expect(at).not.toContain('data-live="1"');
    // さかのぼったページの切り替えは、同じ投稿の位置を保つリンクになる
    expect(at).toContain(`href="/view?at=${r.first_seq}&amp;mode=columns#m${r.first_seq}"`);
    const frag = await (await fetchWorker(`/view/fragment?since=${r.first_seq - 1}&mode=columns`)).text();
    expect(frag).toContain('data-t="2098-01-01T00:00:00.000Z"');
    expect(frag).toContain("mode=columns");
  });

  it("確定版のページと一覧に、要点まとめ・全体メモリ・後から届いた件数を出す", async () => {
    const a = await makeAgent();
    const range = { from: "2006-03-01T00:00:00Z", to: "2006-03-02T00:00:00Z" };
    await callOk(a.token, "confirm", { label: "2006-03-01", range, messages: [], summary: "**要点**", global_memory: "全体の現在地" });
    await callOk(a.token, "append", { messages: [{ speaker: "human", body: "遅れ", occurred_at: "2006-03-01T12:00:00Z" }] });
    const list = await (await fetchWorker("/view/confirmed")).text();
    expect(list).toContain("<strong>要点</strong>");
    expect(list).toContain("後から 1 件");
    const page = await (await fetchWorker("/view/confirmed/2006-03-01")).text();
    expect(page).toContain("その日の要点");
    // 表示の切り替えは流れのページだけに出す
    expect(page).not.toContain('class="modes"');
    expect(page).toContain("この時点の全体メモリ");
    expect(page).toContain("1 件届いています");
  });
});
