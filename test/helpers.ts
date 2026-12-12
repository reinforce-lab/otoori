import { env, exports } from "cloudflare:workers";
import type { Env } from "../src/env";
import { sha256Hex } from "../src/util";

export const testEnv = env as unknown as Env;

const BASE = "https://otoori.test";

let counter = 0;
/** テスト用のエージェントとトークンを作る */
export async function makeAgent(id = `agent${++counter}`, displayName = id): Promise<{ id: string; token: string }> {
  const token = `otr_${id}_${crypto.randomUUID().replace(/-/g, "")}`;
  await testEnv.DB.prepare(
    "INSERT INTO agents (id, display_name, token_hash, token_prefix, created_at) VALUES (?, ?, ?, ?, ?)",
  )
    .bind(id, displayName, await sha256Hex(token), token.slice(0, 12), new Date().toISOString())
    .run();
  return { id, token };
}

export function fetchWorker(path: string, init?: RequestInit): Promise<Response> {
  return (exports as unknown as { default: { fetch: (r: Request) => Promise<Response> } }).default.fetch(
    new Request(BASE + path, init),
  );
}

let rpcId = 0;
export async function mcp(token: string, method: string, params?: unknown, headers: Record<string, string> = {}) {
  const res = await fetchWorker("/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${token}`,
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
  });
  return res;
}

/**
 * 話した時刻（occurred_at）は第3版から必須。試験の多くは時刻そのものを見ないので、
 * 省いたメッセージには今の時刻を補う。必須であることの試験は withOccurredAt を通さずに mcp で直接呼ぶ
 */
export function withOccurredAt(args: unknown): unknown {
  if (!args || typeof args !== "object" || !Array.isArray((args as { messages?: unknown }).messages)) return args;
  const a = args as { messages: unknown[] };
  const now = new Date().toISOString();
  return {
    ...a,
    messages: a.messages.map((m) =>
      m && typeof m === "object" && !Array.isArray(m) && !("occurred_at" in m) ? { ...m, occurred_at: now } : m,
    ),
  };
}

/** tools/call を呼んで、structuredContent と isError を返す（append の occurred_at は補う） */
export async function call(token: string, name: string, args: unknown) {
  const res = await mcp(token, "tools/call", { name, arguments: name === "append" ? withOccurredAt(args) : args });
  if (res.status !== 200) throw new Error(`HTTP ${res.status}: ${await res.text()}`);
  const body = (await res.json()) as { result: { isError?: boolean; structuredContent: any; content: any[] } };
  return { isError: !!body.result.isError, data: body.result.structuredContent, content: body.result.content };
}

export async function callOk(token: string, name: string, args: unknown) {
  const r = await call(token, name, args);
  if (r.isError) throw new Error(`${name} failed: ${JSON.stringify(r.data)}`);
  return r.data;
}

// 1x1 の PNG
export const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** 過去の時刻を持つ生ログを直接入れる（確定版や範囲読みの試験用。received_at はふつうサーバーが付ける） */
export async function insertRaw(
  agentId: string,
  rows: { received_at: string; body: string; heading?: string; speaker?: string }[],
): Promise<number[]> {
  const batchId = `t_test_${crypto.randomUUID()}`;
  await testEnv.DB.prepare("INSERT INTO batches (id, posted_by, received_at) VALUES (?, ?, ?)")
    .bind(batchId, agentId, rows[0].received_at)
    .run();
  const seqs: number[] = [];
  for (const r of rows) {
    const res = await testEnv.DB.prepare(
      "INSERT INTO messages (posted_by, received_at, speaker, heading, body, batch_id) VALUES (?, ?, ?, ?, ?, ?)",
    )
      .bind(agentId, r.received_at, r.speaker ?? "human", r.heading ?? null, r.body, batchId)
      .run();
    seqs.push(Number(res.meta.last_row_id));
  }
  return seqs;
}

export async function countMessages(): Promise<number> {
  const r = await testEnv.DB.prepare("SELECT count(*) AS n FROM messages").first<{ n: number }>();
  return r!.n;
}

export function api(token: string | null, path: string, init: RequestInit = {}) {
  if (path === "/api/append" && typeof init.body === "string") {
    try {
      init = { ...init, body: JSON.stringify(withOccurredAt(JSON.parse(init.body))) };
    } catch {
      // JSON でない本文は、そのまま送る（invalid_json の試験）
    }
  }
  const headers = new Headers(init.headers);
  if (token) headers.set("Authorization", `Bearer ${token}`);
  if (init.body) headers.set("Content-Type", "application/json");
  return fetchWorker(path, { ...init, headers });
}
