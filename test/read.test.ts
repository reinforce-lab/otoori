import { describe, expect, it } from "vitest";
import { call, callOk, insertRaw, makeAgent } from "./helpers";

describe("read（仕様書 5.2 節）", () => {
  it("since で続きを読み、has_more と next_cursor でページを送れる", async () => {
    const a = await makeAgent();
    const r = await callOk(a.token, "append", {
      messages: Array.from({ length: 5 }, (_, i) => ({ speaker: "human", body: `p${i}` })),
    });
    const start = String(r.first_seq - 1);
    const p1 = await callOk(a.token, "read", { since: start, limit: 2 });
    expect(p1.messages.map((m: any) => m.body)).toEqual(["p0", "p1"]);
    expect(p1.has_more).toBe(true);
    const p2 = await callOk(a.token, "read", { since: p1.next_cursor, limit: 2 });
    expect(p2.messages.map((m: any) => m.body)).toEqual(["p2", "p3"]);
    const p3 = await callOk(a.token, "read", { since: p2.next_cursor, limit: 2 });
    expect(p3.messages.map((m: any) => m.body)).toEqual(["p4"]);
    expect(p3.has_more).toBe(false);
    expect(p3.next_cursor).toBe(p3.head_cursor);
  });

  it("何も指定しなければ、最新の 50 件を時間順で返す", async () => {
    const a = await makeAgent();
    await callOk(a.token, "append", { messages: Array.from({ length: 60 }, (_, i) => ({ speaker: "agent", body: `n${i}` })) });
    const rd = await callOk(a.token, "read", {});
    expect(rd.messages).toHaveLength(50);
    expect(rd.messages.at(-1).body).toBe("n59");
    expect(rd.messages[0].seq).toBeLessThan(rd.messages[1].seq);
    expect(rd.next_cursor).toBe(rd.head_cursor);
  });

  it("新着の確認は 1 回の小さな読みで済む（head_cursor と比べる）", async () => {
    const a = await makeAgent();
    const r = await callOk(a.token, "append", { messages: [{ speaker: "agent", body: "x" }] });
    const check = await callOk(a.token, "read", { since: String(r.last_seq), limit: 1, detail: "headings" });
    expect(check.head_cursor).toBe(String(r.last_seq));
    expect(check.messages).toHaveLength(0);
  });

  it("since_my_last_post は、自分の最後の投稿より後に他者が書いた分を返す", async () => {
    const muse = await makeAgent();
    const duet = await makeAgent();
    await callOk(muse.token, "append", { messages: [{ speaker: "human", body: "muse での会話" }] });
    await callOk(duet.token, "append", {
      messages: [
        { speaker: "human", body: "duet での会話 1", heading: "Duet で続き" },
        { speaker: "agent", body: "duet での会話 2" },
      ],
    });
    const rd = await callOk(muse.token, "read", { since_my_last_post: true });
    expect(rd.messages.map((m: any) => m.body).slice(-2)).toEqual(["duet での会話 1", "duet での会話 2"]);
    expect(rd.messages.every((m: any) => m.posted_by !== muse.id)).toBe(true);
    await callOk(muse.token, "append", { messages: [{ speaker: "agent", body: "読みました" }] });
    expect((await callOk(muse.token, "read", { since_my_last_post: true })).messages).toHaveLength(0);
  });

  it("exclude_self で自分の投稿を除く", async () => {
    const a = await makeAgent();
    const b = await makeAgent();
    const r = await callOk(a.token, "append", { messages: [{ speaker: "agent", body: "a1" }] });
    await callOk(b.token, "append", { messages: [{ speaker: "agent", body: "b1" }] });
    const rd = await callOk(a.token, "read", { since: String(r.first_seq - 1), exclude_self: true });
    expect(rd.messages.map((m: any) => m.body)).toEqual(["b1"]);
  });

  it("detail: headings は、ヘディング付きのメッセージだけを本文なしで返し、following_count を付ける", async () => {
    const a = await makeAgent();
    const r = await callOk(a.token, "append", {
      messages: [
        { speaker: "human", body: "前置き" },
        { speaker: "human", body: "名前を決めよう", heading: "名前" },
        { speaker: "agent", body: "候補は 3 つ" },
        { speaker: "human", body: "お通りで" },
        { speaker: "human", body: "次は認証", heading: "認証" },
        { speaker: "agent", body: "案 A で" },
      ],
    });
    const rd = await callOk(a.token, "read", { since: String(r.first_seq - 1), detail: "headings" });
    expect(rd.messages.map((m: any) => [m.heading, m.following_count, m.body])).toEqual([
      ["名前", 3, undefined],
      ["認証", 2, undefined],
    ]);
  });

  it("range は UTC の時刻範囲（from 以上 to 未満）で読み、重なる確定版のラベルを知らせる", async () => {
    const a = await makeAgent();
    const seqs = await insertRaw(a.id, [
      { received_at: "2001-02-02T14:59:59.999Z", body: "前日" },
      { received_at: "2001-02-02T15:00:00.000Z", body: "当日のはじめ" },
      { received_at: "2001-02-03T14:59:59.999Z", body: "当日のおわり" },
      { received_at: "2001-02-03T15:00:00.000Z", body: "翌日" },
    ]);
    const range = { from: "2001-02-03T00:00:00+09:00", to: "2001-02-04T00:00:00+09:00" };
    const rd = await callOk(a.token, "read", { range });
    expect(rd.messages.map((m: any) => m.body)).toEqual(["当日のはじめ", "当日のおわり"]);
    expect(rd.confirmed_labels_in_range).toEqual([]);
    expect(rd.next_cursor).toBe(String(seqs[2]));

    await callOk(a.token, "confirm", {
      label: "2001-02-03",
      range,
      messages: [
        { seq: seqs[1], speaker: "human", body: "当日のはじめ" },
        { seq: seqs[2], speaker: "human", body: "当日のおわり" },
      ],
    });
    expect((await callOk(a.token, "read", { range })).confirmed_labels_in_range).toEqual(["2001-02-03"]);

    // range と since を組み合わせて続きを読む
    const p1 = await callOk(a.token, "read", { range, limit: 1 });
    expect(p1.has_more).toBe(true);
    const p2 = await callOk(a.token, "read", { range, limit: 1, since: p1.next_cursor });
    expect(p2.messages.map((m: any) => m.body)).toEqual(["当日のおわり"]);
    expect(p2.has_more).toBe(false);
  });

  it("矛盾する指定や不正な値は名前付きのエラー", async () => {
    const a = await makeAgent();
    const cases: [unknown, string][] = [
      [{ range: { from: "2026-01-01T00:00:00Z", to: "2026-01-02T00:00:00Z" }, since_my_last_post: true }, "conflicting_modes"],
      [{ limit: 501 }, "invalid_limit"],
      [{ since: "abc" }, "invalid_cursor"],
      [{ detail: "summary" }, "invalid_detail"],
      [{ range: { from: "2026-01-01T00:00:00", to: "2026-01-02T00:00:00Z" } }, "timezone_required"],
    ];
    for (const [args, code] of cases) {
      const r = await call(a.token, "read", args);
      expect(r.data.error.code, code).toBe(code);
    }
  });

  it("read_blob：ないブロブは not_found", async () => {
    const a = await makeAgent();
    expect((await call(a.token, "read_blob", { blob_id: "b_nothing" })).data.error.code).toBe("not_found");
  });
});
