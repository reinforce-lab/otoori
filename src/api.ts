// 素の HTTP の窓口（仕様書 5.3 節）。トークン・入出力・検証は MCP と同じで、同じ関数を呼ぶ。全文検索だけは置かない。
import { peekTokenFromHeaders, resolveAgent, resolvePeekAgent } from "./auth";
import type { Env } from "./env";
import { OtooriError } from "./errors";
import { append, confirm, peek, peekMin, read, readBlob, readConfirmed } from "./store";
import { viewPosition, viewShow } from "./viewpos";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });

async function jsonBody(request: Request): Promise<unknown> {
  try {
    return await request.json();
  } catch {
    throw new OtooriError("invalid_json", "本文を JSON として読めません", 400);
  }
}

/** GET /api/read のクエリを、read の入力の形に直す */
function readQuery(url: URL): Record<string, unknown> {
  const p = url.searchParams;
  const q: Record<string, unknown> = {};
  for (const k of ["since", "limit", "detail", "since_my_last_post", "exclude_self"]) {
    const v = p.get(k);
    if (v !== null) q[k] = v;
  }
  if (p.has("from") || p.has("to")) q.range = { from: p.get("from") ?? undefined, to: p.get("to") ?? undefined };
  if (p.has("occurred_from") || p.has("occurred_to")) {
    q.occurred_range = { from: p.get("occurred_from") ?? undefined, to: p.get("occurred_to") ?? undefined };
  }
  return q;
}

export async function handleApi(request: Request, env: Env, url: URL): Promise<Response> {
  try {
    const path = url.pathname;
    const method = request.method;
    // GET /api/peek-min に専用ヘッダがある時は、そちらを優先して peek 専用の認証にする
    // （Authorization が中継層に上書きされる環境でも見張りが通るように。auth.ts の resolvePeekAgent の説明参照）
    const agent =
      path === "/api/peek-min" && method === "GET" && peekTokenFromHeaders(request.headers) !== null
        ? await resolvePeekAgent(request, env)
        : await resolveAgent(request, env);
    // peek スコープのトークンは GET /api/peek-min だけを通す（案1の見張り用。それ以外は 403）
    if (agent.scope === "peek" && !(path === "/api/peek-min" && method === "GET")) {
      throw new OtooriError("forbidden", "このトークンは peek-min 専用です", 403);
    }
    if (path === "/api/peek-min" && method === "GET") {
      const since = url.searchParams.get("since");
      return json(await peekMin(env, agent, since === null ? {} : { since }));
    }
    if (path === "/api/append" && method === "POST") return json(await append(env, agent, await jsonBody(request)));
    if (path === "/api/read" && method === "GET") return json(await read(env, agent, readQuery(url)));
    if (path === "/api/peek" && method === "GET") {
      const since = url.searchParams.get("since");
      return json(await peek(env, agent, since === null ? {} : { since }));
    }
    // 全文検索（search）は MCP にだけ置く（Issue #2 の決定）
    if (path === "/api/confirm" && method === "POST") return json(await confirm(env, agent, await jsonBody(request)));
    if (path === "/api/confirmed" && method === "GET") {
      const q: Record<string, unknown> = {};
      for (const k of ["label", "version", "cursor", "limit", "detail"]) {
        const v = url.searchParams.get(k);
        if (v !== null) q[k] = v;
      }
      return json(await readConfirmed(env, q));
    }
    if (path === "/api/view/position" && method === "GET") return json(await viewPosition(env, agent, {}));
    if (path === "/api/view/show" && method === "POST") return json(await viewShow(env, agent, await jsonBody(request)));
    const blob = /^\/api\/blob\/([^/]+)$/.exec(path);
    if (blob && method === "GET") return json(await readBlob(env, { blob_id: decodeURIComponent(blob[1]) }));
    return json({ error: { code: "not_found", message: "そのパスはありません" } }, 404);
  } catch (e) {
    if (e instanceof OtooriError) {
      const res = json(e.toJSON(), e.status);
      if (e.status === 401) res.headers.set("WWW-Authenticate", 'Bearer realm="otoori"');
      return res;
    }
    console.error("api failed", e);
    return json({ error: { code: "internal_error", message: "サーバー内部のエラーです" } }, 500);
  }
}
