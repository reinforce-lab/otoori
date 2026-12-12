import { describe, expect, it } from "vitest";
import skillMd from "../skills/otoori/SKILL.md";
// リポジトリでコーディングエージェントが自動で読む置き場所（symlink）。正本と同じ中身であることを確かめる
import claudeSkillMd from "../.claude/skills/otoori/SKILL.md";
import { parseFrontmatter } from "../src/skills";
import { sha256Hex } from "../src/util";
import { fetchWorker, makeAgent, mcp } from "./helpers";

const SKILL_URI = "skill://otoori/SKILL.md";
const MODERN = "2026-07-28";

const expectedDigest = async () => `sha256:${await sha256Hex(new TextEncoder().encode(skillMd))}`;
const expectedSize = () => new TextEncoder().encode(skillMd).byteLength;

let rpcId = 1000;
/** 2026-07-28 版の形のリクエスト（_meta とヘッダを付ける）。overrides でヘッダを差し替え・削除できる */
async function modern(
  token: string,
  method: string,
  params: Record<string, unknown> = {},
  overrides: Record<string, string | null> = {},
  meta: Record<string, unknown> = {
    "io.modelcontextprotocol/protocolVersion": MODERN,
    "io.modelcontextprotocol/clientCapabilities": {},
    "io.modelcontextprotocol/clientInfo": { name: "test", version: "0" },
  },
) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    Authorization: `Bearer ${token}`,
    "MCP-Protocol-Version": MODERN,
    "Mcp-Method": method,
  };
  if (typeof params.name === "string" && method === "tools/call") headers["Mcp-Name"] = params.name;
  if (typeof params.uri === "string" && method === "resources/read") headers["Mcp-Name"] = params.uri;
  for (const [k, v] of Object.entries(overrides)) {
    if (v === null) delete headers[k];
    else headers[k] = v;
  }
  const res = await fetchWorker("/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params: { ...params, _meta: meta } }),
  });
  return { status: res.status, body: (await res.json()) as any };
}

describe("スキルの正本（skills/otoori/SKILL.md）", () => {
  it("frontmatter は name と description を持ち、name はディレクトリ名と一致する", () => {
    const fm = parseFrontmatter(skillMd);
    expect(fm.name).toBe("otoori");
    // 独立に取り出した値とも一致する（frontmatter は SKILL.md と同一内容でなければならない）
    const desc = /^description:[ \t]*(.*)$/m.exec(skillMd)![1].trim();
    expect(fm.description).toBe(desc);
  });

  it(".claude/skills/otoori は正本への symlink で、中身が同じ", () => {
    expect(claudeSkillMd).toBe(skillMd);
  });

  it("frontmatter の読み取りは、扱えない書き方を黙って取りこぼさず例外にする", () => {
    const fm = (body: string) => `---\n${body}\n---\n# x\n`;
    expect(parseFrontmatter(fm('name: a\ndescription: "引用：付き"'))).toEqual({ name: "a", description: "引用：付き" });
    expect(parseFrontmatter(fm("name: a\ndescription: 'it''s'"))).toEqual({ name: "a", description: "it's" });
    expect(() => parseFrontmatter("# no frontmatter")).toThrow();
    expect(() => parseFrontmatter(fm("name: a\ndescription: >\n  folded"))).toThrow();
    expect(() => parseFrontmatter(fm("name: a\ndescription: d\nmetadata:\n  version: 1"))).toThrow();
    expect(() => parseFrontmatter(fm("name: a\ndescription: d\nlicense: [MIT]"))).toThrow();
    expect(() => parseFrontmatter(fm("name: a\ndescription: true"))).toThrow();
    expect(() => parseFrontmatter(fm("name: a"))).toThrow();
    expect(() => parseFrontmatter(fm("name: a\nname: b\ndescription: d"))).toThrow();
  });
});

describe("Skills 拡張（旧世代：initialize で始めるクライアント）", () => {
  it("initialize で resources と Skills 拡張を宣言し、instructions からスキルの URI を指す", async () => {
    const a = await makeAgent();
    const body = (await (await mcp(a.token, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "t", version: "0" } })).json()) as any;
    expect(body.result.protocolVersion).toBe("2025-11-25");
    expect(body.result.capabilities.resources).toEqual({});
    expect(body.result.capabilities.extensions["io.modelcontextprotocol/skills"]).toEqual({});
    expect(body.result.capabilities.tools).toBeDefined();
    expect(body.result.instructions).toContain(SKILL_URI);
  });

  it("initialize で 2026-07-28 を頼まれても旧世代の最新を返す（新世代に initialize はない）", async () => {
    const a = await makeAgent();
    const body = (await (await mcp(a.token, "initialize", { protocolVersion: MODERN, capabilities: {}, clientInfo: { name: "t", version: "0" } })).json()) as any;
    expect(body.result.protocolVersion).toBe("2025-11-25");
  });

  it("skills/list はマニフェスト（SHA-256 とサイズ）付きでお通りのスキルを返す", async () => {
    const a = await makeAgent();
    const body = (await (await mcp(a.token, "skills/list", {})).json()) as any;
    expect(body.result.skills).toHaveLength(1);
    const s = body.result.skills[0];
    expect(s.uri).toBe(SKILL_URI);
    expect(s.frontmatter).toEqual(parseFrontmatter(skillMd));
    expect(s.resources).toEqual([{ uri: SKILL_URI, digest: await expectedDigest(), size: expectedSize() }]);
    expect(s.resources[0].digest).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it("skills/get は同じエントリを返し、知らない URI は -32602", async () => {
    const a = await makeAgent();
    const list = (await (await mcp(a.token, "skills/list", {})).json()) as any;
    const get = (await (await mcp(a.token, "skills/get", { uri: SKILL_URI })).json()) as any;
    expect(get.result.skill).toEqual(list.result.skills[0]);
    const bad = (await (await mcp(a.token, "skills/get", { uri: "skill://nope/SKILL.md" })).json()) as any;
    expect(bad.error.code).toBe(-32602);
  });

  it("resources/list と resources/read で SKILL.md が読め、中身はマニフェストの digest と一致する", async () => {
    const a = await makeAgent();
    const list = (await (await mcp(a.token, "resources/list", {})).json()) as any;
    expect(list.result.resources).toEqual([
      { uri: SKILL_URI, name: "otoori", description: parseFrontmatter(skillMd).description, mimeType: "text/markdown", size: expectedSize() },
    ]);
    const read = (await (await mcp(a.token, "resources/read", { uri: SKILL_URI })).json()) as any;
    const c = read.result.contents[0];
    expect(c).toEqual({ uri: SKILL_URI, mimeType: "text/markdown", text: skillMd });
    expect(`sha256:${await sha256Hex(new TextEncoder().encode(c.text))}`).toBe(await expectedDigest());
    // 旧世代では見つからないリソースは -32002
    const missing = (await (await mcp(a.token, "resources/read", { uri: "skill://otoori/nope.md" })).json()) as any;
    expect(missing.error.code).toBe(-32002);
  });

  it("resources/templates/list は空。知らない cursor は -32602", async () => {
    const a = await makeAgent();
    expect(((await (await mcp(a.token, "resources/templates/list", {})).json()) as any).result.resourceTemplates).toEqual([]);
    expect(((await (await mcp(a.token, "skills/list", { cursor: "x" })).json()) as any).error.code).toBe(-32602);
  });
});

describe("2026-07-28 版（新世代）の受け口", () => {
  it("server/discover：対応版、能力（Skills 拡張）、キャッシュの目安、serverInfo を返す", async () => {
    const a = await makeAgent();
    const { status, body } = await modern(a.token, "server/discover");
    expect(status).toBe(200);
    const r = body.result;
    expect(r.resultType).toBe("complete");
    expect(r.supportedVersions).toContain(MODERN);
    expect(r.supportedVersions).toContain("2025-11-25");
    expect(r.capabilities.resources).toBeDefined();
    expect(r.capabilities.extensions["io.modelcontextprotocol/skills"]).toEqual({});
    expect(r.ttlMs).toBeGreaterThan(0);
    expect(r.cacheScope).toBe("private");
    expect(r._meta["io.modelcontextprotocol/serverInfo"].name).toBe("otoori");
    expect(r.instructions).toContain(SKILL_URI);
  });

  it("skills/list・skills/get・resources/read が resultType とキャッシュの目安付きで動く", async () => {
    const a = await makeAgent();
    const list = await modern(a.token, "skills/list");
    expect(list.status).toBe(200);
    expect(list.body.result.resultType).toBe("complete");
    expect(list.body.result.ttlMs).toBeGreaterThan(0);
    expect(list.body.result.skills[0].resources[0].digest).toBe(await expectedDigest());

    const get = await modern(a.token, "skills/get", { uri: SKILL_URI });
    expect(get.body.result.skill.uri).toBe(SKILL_URI);
    expect(get.body.result.resultType).toBe("complete");
    expect(get.body.result.ttlMs).toBeGreaterThan(0);

    const read = await modern(a.token, "resources/read", { uri: SKILL_URI });
    expect(read.status).toBe(200);
    expect(read.body.result.contents[0].text).toBe(skillMd);
    expect(read.body.result.cacheScope).toBe("private");

    // 新世代では見つからないリソースは -32602
    const missing = await modern(a.token, "resources/read", { uri: "skill://otoori/nope.md" });
    expect(missing.body.error.code).toBe(-32602);
  });

  it("既存のツールもそのまま使える（tools/list・tools/call）", async () => {
    const a = await makeAgent();
    const list = await modern(a.token, "tools/list");
    expect(list.body.result.tools.map((t: any) => t.name).sort()).toEqual(["append", "confirm", "peek", "read", "read_blob", "read_confirmed", "search", "view_position", "view_show"]);
    expect(list.body.result.resultType).toBe("complete");
    const call = await modern(a.token, "tools/call", { name: "append", arguments: { messages: [{ speaker: "human", body: "新世代から", occurred_at: "2026-12-12T01:00:00Z" }] } });
    expect(call.status).toBe(200);
    expect(call.body.result.resultType).toBe("complete");
    expect(call.body.result.isError).toBeFalsy();
    expect(typeof call.body.result.structuredContent.first_seq).toBe("number");
  });

  it("Mcp-Name は =?base64?...?= の形でも受ける", async () => {
    const a = await makeAgent();
    const b64 = btoa(String.fromCharCode(...new TextEncoder().encode(SKILL_URI)));
    const read = await modern(a.token, "resources/read", { uri: SKILL_URI }, { "Mcp-Name": `=?base64?${b64}?=` });
    expect(read.status).toBe(200);
    expect(read.body.result.contents[0].uri).toBe(SKILL_URI);
  });

  it("ヘッダと本文が合わない・足りない時は 400 と -32020", async () => {
    const a = await makeAgent();
    for (const o of [
      { "Mcp-Method": null },
      { "Mcp-Method": "tools/list" },
      { "Mcp-Name": null },
      { "Mcp-Name": "skill://other/SKILL.md" },
      { "MCP-Protocol-Version": null },
      { "MCP-Protocol-Version": "2025-11-25" },
    ] as Record<string, string | null>[]) {
      const r = await modern(a.token, "resources/read", { uri: SKILL_URI }, o);
      expect(r.status, JSON.stringify(o)).toBe(400);
      expect(r.body.error.code, JSON.stringify(o)).toBe(-32020);
    }
  });

  it("_meta の必須項目がない時は 400 と -32602", async () => {
    const a = await makeAgent();
    const r = await modern(a.token, "skills/list", {}, {}, { "io.modelcontextprotocol/protocolVersion": MODERN });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe(-32602);
  });

  it("知らない版は 400 と -32022（対応版の一覧付き）。ヘッダだけでも同じ", async () => {
    const a = await makeAgent();
    const r = await modern(a.token, "skills/list", {}, { "MCP-Protocol-Version": "2099-01-01" }, {
      "io.modelcontextprotocol/protocolVersion": "2099-01-01",
      "io.modelcontextprotocol/clientCapabilities": {},
    });
    expect(r.status).toBe(400);
    expect(r.body.error.code).toBe(-32022);
    expect(r.body.error.data.supported).toContain(MODERN);
    expect(r.body.error.data.requested).toBe("2099-01-01");
    const h = await mcp(a.token, "ping", undefined, { "MCP-Protocol-Version": "1999-01-01" });
    expect(h.status).toBe(400);
    expect(((await h.json()) as any).error.code).toBe(-32022);
  });

  it("実装していないメソッドは 404 と -32601、バッチは 400、通知は 202", async () => {
    const a = await makeAgent();
    const r = await modern(a.token, "prompts/list");
    expect(r.status).toBe(404);
    expect(r.body.error.code).toBe(-32601);

    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${a.token}`,
      "MCP-Protocol-Version": MODERN,
      "Mcp-Method": "tools/list",
    };
    const batch = await fetchWorker("/mcp", { method: "POST", headers, body: JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "tools/list" }]) });
    expect(batch.status).toBe(400);
    const note = await fetchWorker("/mcp", { method: "POST", headers, body: JSON.stringify({ jsonrpc: "2.0", method: "notifications/x" }) });
    expect(note.status).toBe(202);
  });

  it("トークンの確認は今までどおり（なければ 401）", async () => {
    const r = await fetchWorker("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", "MCP-Protocol-Version": MODERN, "Mcp-Method": "skills/list" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "skills/list", params: { _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientCapabilities": {} } } }),
    });
    expect(r.status).toBe(401);
  });
});

describe("素の HTTP でのスキル配布（GET /skill）", () => {
  it("GET /skill と GET /skills/otoori/SKILL.md は SKILL.md をそのまま返し、ETag は digest", async () => {
    for (const path of ["/skill", "/skills/otoori/SKILL.md"]) {
      const res = await fetchWorker(path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get("Content-Type")).toBe("text/markdown; charset=utf-8");
      expect(res.headers.get("ETag")).toBe(`"${await expectedDigest()}"`);
      expect(await res.text()).toBe(skillMd);
    }
  });

  it("If-None-Match が合えば 304。HEAD は本文なし", async () => {
    const etag = `"${await expectedDigest()}"`;
    const res = await fetchWorker("/skill", { headers: { "If-None-Match": etag } });
    expect(res.status).toBe(304);
    const head = await fetchWorker("/skill", { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
  });

  it("知らないパスは 404、GET 以外は 405", async () => {
    expect((await fetchWorker("/skills/otoori/nope.md")).status).toBe(404);
    expect((await fetchWorker("/skills/../wrangler.jsonc")).status).toBe(404);
    expect((await fetchWorker("/skill", { method: "POST", body: "x" })).status).toBe(405);
  });
});
