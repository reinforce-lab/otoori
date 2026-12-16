import { describe, expect, it } from "vitest";
import { PEEK_TOKEN_HEADER } from "../src/auth";
import { sha256Hex } from "../src/util";
import { api, fetchWorker, insertRaw, makeAgent, mcp, testEnv } from "./helpers";

/** peek スコープのトークンを持つエージェントを作る（for_agent の視点で「自分」を判定する） */
async function makePeekAgent(id: string, forAgent: string): Promise<{ id: string; token: string }> {
  const token = `otr_${id}_${crypto.randomUUID().replace(/-/g, "")}`;
  await testEnv.DB.prepare(
    "INSERT INTO agents (id, display_name, token_hash, token_prefix, created_at, scope, for_agent) VALUES (?, ?, ?, ?, ?, 'peek', ?)",
  )
    .bind(id, id, await sha256Hex(token), token.slice(0, 12), new Date().toISOString(), forAgent)
    .run();
  return { id, token };
}

describe("peek-min（案1の見張り用・最小応答）", () => {
  it("本体トークン：{head_seq, has_new, new_count} だけを返し、自分以外の新着を数える", async () => {
    const me = await makeAgent("pm-me");
    const other = await makeAgent("pm-other");
    const mine = await insertRaw(me.id, [{ received_at: "2026-01-01T00:00:00.000Z", body: "自分" }]);
    const theirs = await insertRaw(other.id, [
      { received_at: "2026-01-01T00:01:00.000Z", body: "他人1" },
      { received_at: "2026-01-01T00:02:00.000Z", body: "他人2" },
    ]);

    const res = await api(me.token, `/api/peek-min?since=${mine[0]}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(Object.keys(body).sort()).toEqual(["has_new", "head_seq", "new_count"]);
    expect(body.head_seq).toBe(theirs[1]);
    expect(body.has_new).toBe(true);
    expect(body.new_count).toBe(2);

    const caught = (await (await api(me.token, `/api/peek-min?since=${theirs[1]}`)).json()) as any;
    expect(caught).toMatchObject({ has_new: false, new_count: 0 });

    // since を省くと、自分の最後の投稿が基準になる
    const omitted = (await (await api(me.token, "/api/peek-min")).json()) as any;
    expect(omitted).toMatchObject({ has_new: true, new_count: 2 });
  });

  it("peek トークン：peek-min だけが通り、「自分」は for_agent で判定する", async () => {
    const me = await makeAgent("pm2-me");
    const other = await makeAgent("pm2-other");
    const peekAgent = await makePeekAgent("pm2-peek", me.id);
    const mine = await insertRaw(me.id, [{ received_at: "2026-01-02T00:00:00.000Z", body: "自分" }]);
    await insertRaw(other.id, [{ received_at: "2026-01-02T00:01:00.000Z", body: "他人" }]);

    const ok = await api(peekAgent.token, `/api/peek-min?since=${mine[0]}`);
    expect(ok.status).toBe(200);
    expect((await ok.json()) as any).toMatchObject({ has_new: true, new_count: 1 });

    for (const path of ["/api/read", "/api/peek", "/api/confirmed"]) {
      const res = await api(peekAgent.token, path);
      expect(res.status, path).toBe(403);
    }
    const append = await api(peekAgent.token, "/api/append", {
      method: "POST",
      body: JSON.stringify({ messages: [{ speaker: "agent", body: "だめ" }] }),
    });
    expect(append.status).toBe(403);

    const mcpRes = await mcp(peekAgent.token, "tools/list");
    expect(mcpRes.status).toBe(403);
  });

  it("認証なし・不正トークンは 401", async () => {
    expect((await api(null, "/api/peek-min")).status).toBe(401);
    expect((await api("otr_nope_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "/api/peek-min")).status).toBe(401);
  });
});

describe("peek-min の専用ヘッダ（X-Otoori-Peek-Token）", () => {
  /** Authorization を付けず、専用ヘッダだけで叩く */
  function peekHeader(token: string, path: string) {
    return fetchWorker(path, { headers: { [PEEK_TOKEN_HEADER]: token } });
  }

  it("peek トークンを専用ヘッダで提示すると通り、「自分」は for_agent で判定する", async () => {
    const me = await makeAgent("ph-me");
    const other = await makeAgent("ph-other");
    const peekAgent = await makePeekAgent("ph-peek", me.id);
    const mine = await insertRaw(me.id, [{ received_at: "2026-01-03T00:00:00.000Z", body: "自分" }]);
    await insertRaw(other.id, [{ received_at: "2026-01-03T00:01:00.000Z", body: "他人" }]);

    const res = await peekHeader(peekAgent.token, `/api/peek-min?since=${mine[0]}`);
    expect(res.status).toBe(200);
    expect((await res.json()) as any).toMatchObject({ has_new: true, new_count: 1 });
  });

  it("本体（full）トークンを専用ヘッダで提示しても通さない", async () => {
    const me = await makeAgent("ph2-me");
    const res = await peekHeader(me.token, "/api/peek-min");
    expect(res.status).toBe(401);
  });

  it("不正なトークンを専用ヘッダで提示すると 401", async () => {
    expect((await peekHeader("otr_nope_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx", "/api/peek-min")).status).toBe(401);
    expect((await peekHeader("not-a-token", "/api/peek-min")).status).toBe(401);
  });

  it("専用ヘッダは peek-min 以外では認証に使わない", async () => {
    const peekAgent = await makePeekAgent("ph3-peek", "ph3-me");
    // Authorization なし＋専用ヘッダだけでは、他のエンドポイントは認証できない
    expect((await peekHeader(peekAgent.token, "/api/read")).status).toBe(401);
    expect((await peekHeader(peekAgent.token, "/api/peek")).status).toBe(401);
    // MCP でも使わない
    const mcpRes = await fetchWorker("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", [PEEK_TOKEN_HEADER]: peekAgent.token },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(mcpRes.status).toBe(401);
  });

  it("Authorization と専用ヘッダの両方がある時は、peek-min では専用ヘッダを優先する", async () => {
    const me = await makeAgent("ph4-me");
    const other = await makeAgent("ph4-other");
    const peekAgent = await makePeekAgent("ph4-peek", me.id);
    await insertRaw(me.id, [{ received_at: "2026-01-04T00:00:00.000Z", body: "自分" }]);
    await insertRaw(other.id, [{ received_at: "2026-01-04T00:01:00.000Z", body: "他人" }]);

    // Authorization には other の本体トークン、専用ヘッダには peek トークンを付ける。
    // since を省いた時の基準は視点で変わる：peek（視点=me）なら他人の投稿が新着になるが、
    // other の視点なら新着は無い。結果が peek 側になれば、専用ヘッダ優先と分かる。
    const res = await fetchWorker("/api/peek-min", {
      headers: { Authorization: `Bearer ${other.token}`, [PEEK_TOKEN_HEADER]: peekAgent.token },
    });
    expect(res.status).toBe(200);
    expect((await res.json()) as any).toMatchObject({ has_new: true, new_count: 1 });
  });
});
