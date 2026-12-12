import { describe, expect, it } from "vitest";
import { fetchWorker, makeAgent, mcp, testEnv } from "./helpers";

describe("MCP トランスポート（仕様書 5.1 節）", () => {
  it("initialize：対応する版はそのまま返し、知らない版には最新を返す。セッション ID は出さない", async () => {
    const a = await makeAgent();
    const res = await mcp(a.token, "initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "test", version: "0" },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Mcp-Session-Id")).toBeNull();
    expect(res.headers.get("Content-Type")).toContain("application/json");
    const body = (await res.json()) as any;
    expect(body.result.protocolVersion).toBe("2025-06-18");
    expect(body.result.serverInfo.name).toBe("otoori");
    expect(body.result.capabilities.tools).toBeDefined();
    expect(body.result.instructions).toContain("append");

    const res2 = await mcp(a.token, "initialize", { protocolVersion: "1999-01-01", capabilities: {}, clientInfo: { name: "t", version: "0" } });
    expect(((await res2.json()) as any).result.protocolVersion).toBe("2025-11-25");
  });

  it("通知には本文なしの 202 を返す", async () => {
    const a = await makeAgent();
    const res = await fetchWorker("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${a.token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
    });
    expect(res.status).toBe(202);
    expect(await res.text()).toBe("");
  });

  it("tools/list は 9 つのツールを返し、読み取りの 6 つに readOnlyHint を付ける", async () => {
    const a = await makeAgent();
    const body = (await (await mcp(a.token, "tools/list")).json()) as any;
    const tools = body.result.tools as any[];
    expect(tools.map((t) => t.name).sort()).toEqual(["append", "confirm", "peek", "read", "read_blob", "read_confirmed", "search", "view_position", "view_show"]);
    const ro = tools.filter((t) => t.annotations.readOnlyHint).map((t) => t.name).sort();
    expect(ro).toEqual(["peek", "read", "read_blob", "read_confirmed", "search", "view_position"]);
    for (const t of tools) expect(t.inputSchema.type).toBe("object");
  });

  it("GET /mcp は 405（エージェントへのプッシュはしない）", async () => {
    const res = await fetchWorker("/mcp", { method: "GET", headers: { Accept: "text/event-stream" } });
    expect(res.status).toBe(405);
  });

  it("トークンがない・違う・失効している時は 401", async () => {
    const none = await fetchWorker("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(none.status).toBe(401);
    expect(none.headers.get("WWW-Authenticate")).toContain("Bearer");
    expect((await mcp("otr_nobody_xxxx", "ping")).status).toBe(401);

    const a = await makeAgent();
    expect((await mcp(a.token, "ping")).status).toBe(200);
    await testEnv.DB.prepare("UPDATE agents SET revoked_at = ? WHERE id = ?").bind(new Date().toISOString(), a.id).run();
    expect((await mcp(a.token, "ping")).status).toBe(401);
  });

  it("知らないメソッドは -32601、知らないツールは -32602、壊れた JSON は 400", async () => {
    const a = await makeAgent();
    expect(((await (await mcp(a.token, "prompts/list")).json()) as any).error.code).toBe(-32601);
    expect(((await (await mcp(a.token, "tools/call", { name: "purge", arguments: {} })).json()) as any).error.code).toBe(-32602);
    const bad = await fetchWorker("/mcp", {
      method: "POST",
      headers: { Authorization: `Bearer ${a.token}`, "Content-Type": "application/json" },
      body: "{not json",
    });
    expect(bad.status).toBe(400);
  });

  it("対応していない MCP-Protocol-Version ヘッダは 400", async () => {
    const a = await makeAgent();
    expect((await mcp(a.token, "ping", undefined, { "MCP-Protocol-Version": "1999-01-01" })).status).toBe(400);
    expect((await mcp(a.token, "ping", undefined, { "MCP-Protocol-Version": "2025-06-18" })).status).toBe(200);
  });

  it("入力の誤りはツールのエラー（isError）として返す", async () => {
    const a = await makeAgent();
    const res = await mcp(a.token, "tools/call", { name: "append", arguments: { messages: [] } });
    const body = (await res.json()) as any;
    expect(body.result.isError).toBe(true);
    expect(body.result.structuredContent.error.code).toBe("messages_required");
  });
});
