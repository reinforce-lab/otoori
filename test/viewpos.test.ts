import { beforeEach, describe, expect, it } from "vitest";
import { GOTO_TTL_MS } from "../src/viewpos";
import { call, callOk, fetchWorker, makeAgent, testEnv } from "./helpers";

/** 閲覧ページの代わりに、位置を伝える */
function report(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  return fetchWorker("/view/position", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ device: "Mac", page: "latest", mode: "single", visible: [], at_end: false, ...body }),
  });
}

async function headFor(client: string) {
  return (await (await fetchWorker(`/view/head?client=${client}`)).json()) as { head_seq: number; goto?: { id: string; seq: number } };
}

/** 分ごとに話した時刻を進めて n 件書く。呼ぶたびに後の日にずらし、後から書いた分が流れの後ろに来るようにする */
let day = 0;
async function appendMany(token: string, n: number, label: string) {
  const base = Date.parse("2027-01-01T00:00:00Z") + day++ * 86_400_000;
  const r = await callOk(token, "append", {
    messages: Array.from({ length: n }, (_, i) => ({
      speaker: "agent",
      body: `${label}${i}`,
      occurred_at: new Date(base + i * 60_000).toISOString(),
    })),
  });
  return r.seqs as number[];
}

beforeEach(async () => {
  await testEnv.DB.prepare("DELETE FROM view_clients").run();
});

describe("投稿の位置で開くリンク（?around=N）", () => {
  it("その投稿の前後を出して目印を付け、後ろに続きがあれば自動更新しない", async () => {
    const a = await makeAgent();
    const seqs = await appendMany(a.token, 80, "前後");
    const target = seqs[10];
    const res = await fetchWorker(`/view?around=${target}`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain(`class="msg speaker-agent focus" id="m${target}"`);
    expect(html).toContain('data-page="around"');
    expect(html).toContain(`>前後0<`); // 前は 10 件しかないので全部出る
    expect(html).toContain(`>前後35<`); // 後ろ 25 件まで
    expect(html).not.toContain(`>前後36<`);
    expect(html).toContain("それより後を読む");
    expect(html).toContain(`href="/view?around=${seqs[35]}#m${seqs[35]}"`);
    expect(html).not.toContain('data-live="1"');
    // 後ろに続きがあるので「ここまでが最新」の目印は置かない
    expect(html).not.toContain("end-mark");
    // 投稿ごとの #番号 は、この形のリンクになる
    expect(html).toContain(`href="/view?around=${seqs[0]}#m${seqs[0]}"`);
  });

  it("後ろが最新まで届いていれば、最新の流れと同じく新着を足す", async () => {
    const a = await makeAgent();
    const seqs = await appendMany(a.token, 5, "最新近く");
    const html = await (await fetchWorker(`/view?around=${seqs[3]}&mode=columns`)).text();
    expect(html).toContain('data-live="1"');
    expect(html).toContain('data-mode="columns"');
    expect(html).toContain(`id="m${seqs[3]}"`);
    expect(html).not.toContain("それより後を読む");
    // 最新まで届いているので、余白の帯に「ここまでが最新」の目印を置く
    expect(html).toContain('<div class="end-mark" hidden>');
    // 表示の切り替えのリンクも、同じ投稿の位置を保つ
    expect(html).toContain(`href="/view?around=${seqs[3]}&amp;mode=single#m${seqs[3]}"`);
  });

  it("ない投稿は 404 で知らせる", async () => {
    const res = await fetchWorker("/view?around=99999999");
    expect(res.status).toBe(404);
    expect(await res.text()).toContain("その投稿は見つかりません");
  });

  it("peek は、投稿の位置で開く URL の形を返す", async () => {
    const a = await makeAgent();
    const p = await callOk(a.token, "peek", {});
    expect(p.view_url_template).toBe("https://otoori.test/view?around={seq}#m{seq}");
  });
});

describe("著者が見ている位置（view_position）", () => {
  it("閲覧ページが伝えた位置を、最後に操作された画面のものとして返す", async () => {
    const a = await makeAgent();
    const empty = await callOk(a.token, "view_position", {});
    expect(empty.viewing).toBeNull();

    expect((await report({ client: "client-mac-0001", visible: [5, 6, 7], initial: true })).status).toBe(204);
    await new Promise((r) => setTimeout(r, 5));
    expect((await report({ client: "client-phone-001", device: "iPhone", visible: [20, 21], mode: "columns", interacted: true })).status).toBe(204);
    let v = await callOk(a.token, "view_position", {});
    expect(v.viewing.device).toBe("iPhone");
    expect(v.viewing.visible_seqs).toEqual([20, 21]);
    expect(v.viewing.first_seq).toBe(20);
    expect(v.viewing.last_seq).toBe(21);
    expect(v.viewing.mode).toBe("columns");
    expect(v.viewing.view_url).toBe("https://otoori.test/view?around=21&mode=columns#m21");
    expect(v.other_screens.map((s: any) => s.device)).toEqual(["Mac"]);

    // 操作を伴わない報告（新着への追従など）は、今見ている画面を変えない
    await new Promise((r) => setTimeout(r, 5));
    await report({ client: "client-mac-0001", visible: [8, 9], at_end: true });
    v = await callOk(a.token, "view_position", {});
    expect(v.viewing.device).toBe("iPhone");

    // Mac を触れば Mac が今見ている画面になる
    await new Promise((r) => setTimeout(r, 5));
    await report({ client: "client-mac-0001", visible: [9, 10], interacted: true });
    v = await callOk(a.token, "view_position", {});
    expect(v.viewing.device).toBe("Mac");
    expect(v.viewing.visible_seqs).toEqual([9, 10]);
  });

  it("よそのサイトからの書き込みと、形の違う本文は受けない", async () => {
    expect((await report({ client: "client-evil-001" }, { Origin: "https://evil.example" })).status).toBe(403);
    expect((await report({ client: "client-evil-002" }, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
    const plain = await fetchWorker("/view/position", { method: "POST", headers: { "Content-Type": "text/plain" }, body: "{}" });
    expect(plain.status).toBe(415);
    expect((await report({ client: "x" })).status).toBe(400);
    expect((await fetchWorker("/view/position")).status).toBe(405);
    const n = await testEnv.DB.prepare("SELECT count(*) AS n FROM view_clients").first<{ n: number }>();
    expect(n!.n).toBe(0);
  });
});

describe("閲覧ページを投稿まで動かす（view_show）", () => {
  it("開いている画面がなければ、届かなかったことと、渡せるリンクを返す", async () => {
    const a = await makeAgent();
    const [seq] = await appendMany(a.token, 1, "画面なし");
    const r = await callOk(a.token, "view_show", { seq, wait: false });
    expect(r.delivered).toBe(false);
    expect(r.reason).toBe("no_screen");
    expect(r.view_url).toBe(`https://otoori.test/view?around=${seq}#m${seq}`);
  });

  it("最後に操作された画面に指示を置き、画面が受け取ったら消える", async () => {
    const a = await makeAgent();
    const [seq] = await appendMany(a.token, 1, "動かす先");
    await report({ client: "client-mac-0002", initial: true });
    await new Promise((r) => setTimeout(r, 5));
    await report({ client: "client-phone-002", device: "iPhone", interacted: true });

    const r = await callOk(a.token, "view_show", { seq: String(seq), wait: false });
    expect(r.delivered).toBe(false);
    expect(r.screen.device).toBe("iPhone");
    expect((await headFor("client-mac-0002")).goto).toBeUndefined();
    const h = await headFor("client-phone-002");
    expect(h.goto?.seq).toBe(seq);
    expect((await callOk(a.token, "view_position", {})).viewing.pending_show.seq).toBe(seq);

    // 違う印の受け取りでは消えない
    await report({ client: "client-phone-002", device: "iPhone", ack: "g_0000000000" });
    expect((await headFor("client-phone-002")).goto?.id).toBe(h.goto!.id);
    await report({ client: "client-phone-002", device: "iPhone", ack: h.goto!.id, visible: [seq] });
    expect((await headFor("client-phone-002")).goto).toBeUndefined();
  });

  it("画面が待つ間に受け取れば delivered: true を返す", async () => {
    const a = await makeAgent();
    const [seq] = await appendMany(a.token, 1, "待って受け取る");
    await report({ client: "client-mac-0003", initial: true });
    const pending = callOk(a.token, "view_show", { seq });
    // 閲覧ページの代わりに、指示が置かれるのを待って受け取る
    let id: string | undefined;
    for (let i = 0; i < 40 && !id; i++) {
      await new Promise((r) => setTimeout(r, 100));
      id = (await headFor("client-mac-0003")).goto?.id;
    }
    expect(id).toBeTruthy();
    await report({ client: "client-mac-0003", ack: id });
    const r = await pending;
    expect(r.delivered).toBe(true);
  });

  it("古い指示は画面に渡さない", async () => {
    const a = await makeAgent();
    const [seq] = await appendMany(a.token, 1, "古い指示");
    await report({ client: "client-mac-0004", initial: true });
    await callOk(a.token, "view_show", { seq, wait: false });
    await testEnv.DB.prepare("UPDATE view_clients SET goto_at = ? WHERE client_id = ?")
      .bind(new Date(Date.now() - GOTO_TTL_MS - 1000).toISOString(), "client-mac-0004")
      .run();
    expect((await headFor("client-mac-0004")).goto).toBeUndefined();
  });

  it("ない投稿や不正な seq はエラーにする", async () => {
    const a = await makeAgent();
    const r1 = await call(a.token, "view_show", { seq: 99999999, wait: false });
    expect(r1.isError).toBe(true);
    expect(r1.data.error.code).toBe("not_found");
    const r2 = await call(a.token, "view_show", { seq: "abc", wait: false });
    expect(r2.data.error.code).toBe("invalid_seq");
  });
});
