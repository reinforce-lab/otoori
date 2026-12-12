// MCP の Streamable HTTP トランスポートを、ステートレス・JSON 応答で受ける（仕様書 5.1 節）。
// セッション ID は発行しない。GET（サーバーからのストリーム）は 405。エージェントへのプッシュはしない。
import { resolveAgent } from "./auth";
import type { Agent, Env } from "./env";
import { OtooriError } from "./errors";
import { toolByName, TOOLS } from "./tools";

export const SERVER_VERSION = "0.1.0";
export const SUPPORTED_PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST = SUPPORTED_PROTOCOL_VERSIONS[0];

const INSTRUCTIONS = `お通りは、著者と複数のエージェントの会話を時間軸の一本の流れとして集める、追記専用の箱です。
- 書く：著者との会話が一つ区切れたら append でまとめて送る。話題の節目にあたるメッセージにだけ heading を付け、長い詳細や画像はブロブにする。
- 読む：「今までの流れを読んで」と言われたら、read({ since_my_last_post: true, detail: "headings" }) で見出しを走査し、必要な区間だけ detail: "full" や read_blob で読む。カーソルを持てるなら since を使う。
- 時刻はすべて UTC（タイムゾーン付きの ISO 8601）。サーバーは「一日」を知らないので、日付の範囲は呼ぶ側で UTC に換算する。
- 確定版：confirm で UTC 範囲の確定版を登録し、read_confirmed で読む。`;

type JsonRpcId = string | number | null;
interface JsonRpcMessage {
  jsonrpc?: string;
  id?: JsonRpcId;
  method?: string;
  params?: Record<string, unknown>;
}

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
    return json(rpcError(null, -32600, `Unsupported MCP-Protocol-Version: ${headerVersion}`), 400);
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

  let payload: unknown;
  try {
    payload = await request.json();
  } catch {
    return json(rpcError(null, -32700, "Parse error"), 400);
  }

  const batch = Array.isArray(payload);
  const messages = (batch ? payload : [payload]) as JsonRpcMessage[];
  if (!messages.length) return json(rpcError(null, -32600, "Invalid Request"), 400);

  const responses: unknown[] = [];
  for (const msg of messages) {
    const res = await handleOne(msg, env, agent);
    if (res) responses.push(res);
  }
  // 通知や応答だけなら、本文なしの 202
  if (!responses.length) return new Response(null, { status: 202 });
  return json(batch ? responses : responses[0]);
}

async function handleOne(msg: JsonRpcMessage, env: Env, agent: Agent): Promise<unknown | null> {
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0") {
    return rpcError(null, -32600, "Invalid Request");
  }
  const isRequest = typeof msg.method === "string" && msg.id !== undefined;
  if (!isRequest) return null; // 通知（notifications/initialized など）とクライアントからの応答
  const id = msg.id as JsonRpcId;

  switch (msg.method) {
    case "initialize": {
      const requested = typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : LATEST;
      return rpcResult(id, {
        protocolVersion: SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : LATEST,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "otoori", title: "お通り", version: SERVER_VERSION },
        instructions: INSTRUCTIONS,
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, {
        tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({
          name,
          title,
          description,
          inputSchema,
          annotations,
        })),
      });
    case "tools/call":
      return toolsCall(id, msg.params ?? {}, env, agent);
    default:
      return rpcError(id, -32601, `Method not found: ${msg.method}`);
  }
}

async function toolsCall(id: JsonRpcId, params: Record<string, unknown>, env: Env, agent: Agent) {
  const name = params.name;
  if (typeof name !== "string" || !toolByName(name)) {
    return rpcError(id, -32602, `Unknown tool: ${String(name)}`);
  }
  return rpcResult(id, await callTool(params, env, agent));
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
