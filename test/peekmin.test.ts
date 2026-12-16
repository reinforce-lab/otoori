import { describe, expect, it } from "vitest";
import { sha256Hex } from "../src/util";
import { api, insertRaw, makeAgent, mcp, testEnv } from "./helpers";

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
