// MCP の Streamable HTTP トランスポートを、ステートレス・JSON 応答で受ける（仕様書 5.1 節）。
// セッション ID は発行しない。GET（サーバーからのストリーム）は 405。エージェントへのプッシュはしない。
//
// 二つの世代の版を同じ /mcp で受ける（2026-07-28 版の「dual-era」サーバー）。
//   旧世代（legacy）：2025-11-25 以前。initialize で版を決める。今までどおり。
//   新世代（modern）：2026-07-28。initialize はなく、各リクエストの _meta に版とクライアントの能力が載る。
//                     server/discover、resultType、ttlMs／cacheScope、HTTP ヘッダとの突き合わせがある。
// Claude Code は新世代で話すサーバーからしかスキル（Skills 拡張）を読まないので、新世代の受け口を足した（Issue #3）。
import { resolveAgent } from "./auth";
import type { Agent, Env } from "./env";
import { OtooriError } from "./errors";
import { getSkill, listSkillResources, listSkills, readSkillResource, SKILLS_EXTENSION } from "./skills";
import { toolByName, TOOLS } from "./tools";
import { base64ToBytes } from "./util";

export const SERVER_VERSION = "0.1.0";
export const LEGACY_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
export const MODERN_PROTOCOL_VERSIONS = ["2026-07-28"];
export const SUPPORTED_PROTOCOL_VERSIONS = [...MODERN_PROTOCOL_VERSIONS, ...LEGACY_PROTOCOL_VERSIONS];
const LATEST_LEGACY = LEGACY_PROTOCOL_VERSIONS[0];

const META_VERSION = "io.modelcontextprotocol/protocolVersion";
const META_CLIENT_CAPS = "io.modelcontextprotocol/clientCapabilities";
const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";

/** 新世代の結果に付けるキャッシュの目安。中身は deploy の時にしか変わらない。トークンごとの応答なので private */
const CACHE = { ttlMs: 300_000, cacheScope: "private" } as const;

const SERVER_INFO = { name: "otoori", title: "お通り", version: SERVER_VERSION };

const INSTRUCTIONS = `お通りは、著者と複数のエージェントの会話を時間軸の一本の流れとして集める、追記専用の箱です。読み方・持ち方は各エージェントが決めてかまいません。
- 書く：会話の外で動く作業者が、会話の生ログを一言一句そのまま append で送る。各メッセージに話した時刻 occurred_at（必須）、どの会話かを venue に入れ、重複を避けたければ source_ref を付ける。お通りは掲示板ではないので、他のエージェントへの連絡や質問には使わない。
- 読む：read は seq（届いた順）で読む。since を渡せば差分だけが返り、遅れて届いた投稿も見落とさない。軽く様子を見るなら peek、流れを掴むなら detail: "headings" か "digest"、本文は "full" や read_blob で読める。
- 探す：search で、語を含むメッセージを新しい順に探せる（エージェント専用）。
- 著者の画面：view_position で著者が閲覧ページのどこを見ているか（画面に出ている seq）を読み、view_show で閲覧ページをその投稿まで動かせる。投稿の位置で開くリンクは <お通りの URL>/view?around=<seq>#m<seq>（peek の view_url_template）。
- 時刻はすべて UTC（タイムゾーン付きの ISO 8601）。サーバーは「一日」を知らないので、日付の範囲は呼ぶ側で UTC に換算する。
- 確定版：confirm で話した時刻の範囲の確定版を、要点まとめ・全体メモリと一緒に登録し、read_confirmed で読む。今の全体メモリは read_confirmed の一覧の current_global_memory が指す版にある。
- 使い方の手引き（スキル）：skill://otoori/SKILL.md。resources/read で読める。`;

const CAPABILITIES = {
  tools: { listChanged: false },
  resources: {},
  extensions: { [SKILLS_EXTENSION]: {} },
};

type JsonRpcId = string | number | null;
interface JsonRpcMessage {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
}

type Era = "legacy" | "modern";

const rpcResult = (id: JsonRpcId, result: unknown) => ({ jsonrpc: "2.0", id, result });
const rpcError = (id: JsonRpcId, code: number, message: string, data?: unknown) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message, ...(data !== undefined ? { data } : {}) },
});

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });

const unsupportedVersion = (id: JsonRpcId, requested: string) =>
  json(
    rpcError(id, -32022, "Unsupported protocol version", { supported: SUPPORTED_PROTOCOL_VERSIONS, requested }),
    400,
  );

/**
 * MCP の入口。agent を渡された時（OAuth のアクセストークンで認証済み）はそのまま使い、
 * 渡されない時はベアラートークン（案 A）から決める。
 */
export async function handleMcp(request: Request, env: Env, authenticated?: Agent): Promise<Response> {
  if (request.method !== "POST") {
    return new Response("Method Not Allowed: this server is stateless and does not open a stream", {
      status: 405,
      headers: { Allow: "POST" },
    });
  }

  const headerVersion = request.headers.get("MCP-Protocol-Version");
  if (headerVersion && !SUPPORTED_PROTOCOL_VERSIONS.includes(headerVersion)) {
    return unsupportedVersion(null, headerVersion);
  }

  let agent: Agent;
  try {
    agent = authenticated ?? (await resolveAgent(request, env));
  } catch (e) {
    if (e instanceof OtooriError && e.status === 401) {
      return json(rpcError(null, -32001, e.message), 401, { "WWW-Authenticate": 'Bearer realm="otoori"' });
    }
    throw e;
  }

  // peek スコープのトークンは MCP では何もさせない（窓口は GET /api/peek-min だけ）
  if (agent.scope === "peek") {
    return json(rpcError(null, -32001, "このトークンは peek-min 専用です"), 403);
  }

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json(rpcError(null, -32700, "Parse error"), 400);
  }

  const headerModern = !!headerVersion && MODERN_PROTOCOL_VERSIONS.includes(headerVersion);

  if (!Array.isArray(payload)) {
    const msg = payload as JsonRpcMessage;
    const metaVersion = metaOf(msg)?.[META_VERSION];
    if (typeof metaVersion === "string" && !SUPPORTED_PROTOCOL_VERSIONS.includes(metaVersion)) {
      return unsupportedVersion(idOf(msg), metaVersion);
    }
    const metaModern = typeof metaVersion === "string" && MODERN_PROTOCOL_VERSIONS.includes(metaVersion);
    if (headerModern || metaModern) return handleModern(msg, request, env, agent);
  } else if (headerModern) {
    return json(rpcError(null, -32600, "Invalid Request: batches are not allowed in protocol 2026-07-28"), 400);
  }

  // 旧世代（initialize で版を決める）。今までどおり
  const batch = Array.isArray(payload);
  const messages = (batch ? payload : [payload]) as JsonRpcMessage[];
  if (!messages.length) return json(rpcError(null, -32600, "Invalid Request"), 400);

  const responses: unknown[] = [];
  for (const msg of messages) {
    const res = await handleLegacy(msg, env, agent);
    if (res) responses.push(res);
  }
  // 通知や応答だけなら、本文なしの 202
  if (!responses.length) return new Response(null, { status: 202 });
  return json(batch ? responses : responses[0]);
}

function metaOf(msg: JsonRpcMessage): Record<string, unknown> | undefined {
  if (!msg || typeof msg !== "object") return undefined;
  const meta = (msg.params as { _meta?: unknown } | undefined)?._meta;
  return meta && typeof meta === "object" && !Array.isArray(meta) ? (meta as Record<string, unknown>) : undefined;
}

function idOf(msg: JsonRpcMessage): JsonRpcId {
  return msg && typeof msg === "object" && (typeof msg.id === "string" || typeof msg.id === "number") ? msg.id : null;
}

async function handleLegacy(msg: JsonRpcMessage, env: Env, agent: Agent): Promise<unknown | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
    return rpcError(null, -32600, "Invalid Request");
  }
  const isRequest = typeof msg.method === "string" && msg.id !== undefined;
  if (!isRequest) return null; // 通知（notifications/initialized など）とクライアントからの応答
  const id = msg.id as JsonRpcId;

  if (msg.method === "initialize") {
    const requested = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : LATEST_LEGACY;
    return rpcResult(id, {
      protocolVersion: LEGACY_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST_LEGACY,
      capabilities: CAPABILITIES,
      serverInfo: SERVER_INFO,
      instructions: INSTRUCTIONS,
    });
  }
  const out = await dispatch(msg.method as string, msg.params ?? {}, env, agent, "legacy");
  return "error" in out ? rpcError(id, out.error.code, out.error.message) : rpcResult(id, out.result);
}

/** 新世代：本文はリクエスト 1 件。版とクライアントの能力は _meta に、メソッド名などは HTTP ヘッダにも載る */
async function handleModern(msg: JsonRpcMessage, request: Request, env: Env, agent: Agent): Promise<Response> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return json(rpcError(idOf(msg), -32600, "Invalid Request"), 400);
  }
  // 新世代の HTTP にはクライアントからの通知が定義されていない。届いても受け取るだけ
  if (msg.id === undefined) return new Response(null, { status: 202 });
  if (typeof msg.id !== "string" && typeof msg.id !== "number") {
    return json(rpcError(null, -32600, "Invalid Request: id must be a string or a number"), 400);
  }
  const id = msg.id;
  const method = msg.method;
  const params = (msg.params ?? {}) as Record<string, unknown>;
  const meta = metaOf(msg);

  // 必須の _meta
  const metaVersion = meta?.[META_VERSION];
  if (typeof metaVersion !== "string") {
    return json(rpcError(id, -32602, `Invalid params: _meta["${META_VERSION}"] is required`), 400);
  }
  const caps = meta?.[META_CLIENT_CAPS];
  if (!caps || typeof caps !== "object" || Array.isArray(caps)) {
    return json(rpcError(id, -32602, `Invalid params: _meta["${META_CLIENT_CAPS}"] is required`), 400);
  }
  if (!MODERN_PROTOCOL_VERSIONS.includes(metaVersion)) return unsupportedVersion(id, metaVersion);

  // HTTP ヘッダと本文の突き合わせ（仕様の Server Validation）
  const mismatch = (message: string) => json(rpcError(id, -32020, `Header mismatch: ${message}`), 400);
  const headerVersion = request.headers.get("MCP-Protocol-Version");
  if (!headerVersion) return mismatch("MCP-Protocol-Version header is required");
  if (headerVersion !== metaVersion) {
    return mismatch(`MCP-Protocol-Version header '${headerVersion}' does not match _meta '${metaVersion}'`);
  }
  const headerMethod = request.headers.get("Mcp-Method");
  if (!headerMethod) return mismatch("Mcp-Method header is required");
  if (headerMethod !== method) return mismatch(`Mcp-Method header '${headerMethod}' does not match body '${method}'`);
  const nameField = method === "tools/call" || method === "prompts/get" ? "name" : method === "resources/read" ? "uri" : null;
  if (nameField) {
    const raw = request.headers.get("Mcp-Name");
    if (raw === null) return mismatch("Mcp-Name header is required");
    const decoded = decodeHeaderValue(raw);
    if (decoded === null) return mismatch("Mcp-Name header is malformed");
    if (decoded !== params[nameField]) return mismatch(`Mcp-Name header does not match body ${nameField}`);
  }

  if (method === "server/discover") {
    return json(
      rpcResult(id, {
        resultType: "complete",
        supportedVersions: SUPPORTED_PROTOCOL_VERSIONS,
        capabilities: CAPABILITIES,
        instructions: INSTRUCTIONS,
        ...CACHE,
        _meta: { [META_SERVER_INFO]: SERVER_INFO },
      }),
    );
  }
  const out = await dispatch(method, params, env, agent, "modern");
  if ("error" in out) {
    // 実装していないメソッドは 404（旧世代の HTTP+SSE サーバーの 404 と、本文の JSON-RPC エラーで見分けられる）
    return json(rpcError(id, out.error.code, out.error.message), out.error.code === -32601 ? 404 : 200);
  }
  const result = out.result as Record<string, unknown>;
  return json(
    rpcResult(id, {
      ...result,
      resultType: "complete",
      ...(CACHEABLE.has(method) ? CACHE : {}),
      _meta: { ...((result._meta as Record<string, unknown>) ?? {}), [META_SERVER_INFO]: SERVER_INFO },
    }),
  );
}

/**
 * 新世代で ttlMs と cacheScope を付ける結果（server/discover は別に付ける）。
 * skills/get は SEP-2640 では未決だが、公式 TypeScript SDK 2.x のクライアントは必須として検証するので付ける。
 */
const CACHEABLE = new Set(["tools/list", "resources/list", "resources/read", "resources/templates/list", "skills/list", "skills/get"]);

/** Mcp-Name の値。=?base64?...?= の形なら UTF-8 として戻す。壊れていれば null */
function decodeHeaderValue(raw: string): string | null {
  const m = /^=\?base64\?(.*)\?=$/.exec(raw);
  if (!m) return raw;
  const bytes = base64ToBytes(m[1]);
  if (!bytes) return null;
  try {
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    return null;
  }
}

type DispatchResult = { result: unknown } | { error: { code: number; message: string } };

/** 両世代で共通のメソッド。版ごとに違うのは、見つからないリソースのエラーコードだけ */
async function dispatch(method: string, params: Record<string, unknown>, env: Env, agent: Agent, era: Era): Promise<DispatchResult> {
  const invalidCursor = (): DispatchResult => ({ error: { code: -32602, message: "Invalid params: unknown cursor" } });
  switch (method) {
    case "ping":
      return { result: {} };
    case "tools/list":
      return {
        result: {
          tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({
            name,
            title,
            description,
            inputSchema,
            annotations,
          })),
        },
      };
    case "tools/call": {
      const name = params.name;
      if (typeof name !== "string" || !toolByName(name)) {
        return { error: { code: -32602, message: `Unknown tool: ${String(name)}` } };
      }
      return { result: await callTool(params, env, agent) };
    }
    case "resources/list":
      if (params.cursor !== undefined) return invalidCursor();
      return { result: { resources: await listSkillResources() } };
    case "resources/templates/list":
      if (params.cursor !== undefined) return invalidCursor();
      return { result: { resourceTemplates: [] } };
    case "resources/read": {
      const uri = params.uri;
      const content = typeof uri === "string" ? await readSkillResource(uri) : null;
      if (!content) {
        // 見つからないリソース：2025-11-25 以前は -32002、2026-07-28 は -32602
        return { error: { code: era === "legacy" ? -32002 : -32602, message: `Resource not found: ${String(uri)}` } };
      }
      return { result: { contents: [content] } };
    }
    case "skills/list":
      if (params.cursor !== undefined) return invalidCursor();
      return { result: { skills: await listSkills() } };
    case "skills/get": {
      const uri = params.uri;
      const skill = typeof uri === "string" ? await getSkill(uri) : null;
      if (!skill) return { error: { code: -32602, message: `Invalid params: not a skill served here: ${String(uri)}` } };
      return { result: { skill } };
    }
    default:
      return { error: { code: -32601, message: `Method not found: ${method}` } };
  }
}

/** ツールを実行し、MCP の CallToolResult の形にする。入力の誤りはツールのエラー（isError）として返す */
export async function callTool(params: Record<string, unknown>, env: Env, agent: Agent) {
  const tool = toolByName(String(params.name));
  if (!tool) return { isError: true, content: [{ type: "text", text: `Unknown tool: ${String(params.name)}` }] };
  try {
    const result = (await tool.run(env, agent, params.arguments ?? {})) as Record<string, unknown>;
    const content: unknown[] = [{ type: "text", text: JSON.stringify(result) }];
    if (tool.name === "read_blob" && typeof result.data_base64 === "string") {
      content.push({ type: "image", data: result.data_base64, mimeType: result.content_type });
    }
    return { content, structuredContent: result };
  } catch (e) {
    if (e instanceof OtooriError) {
      const body = e.toJSON();
      return { isError: true, content: [{ type: "text", text: JSON.stringify(body) }], structuredContent: body };
    }
    console.error("tool failed", tool.name, e);
    const body = { error: { code: "internal_error", message: "サーバー内部のエラーです" } };
    return { isError: true, content: [{ type: "text", text: JSON.stringify(body) }], structuredContent: body };
  }
}
