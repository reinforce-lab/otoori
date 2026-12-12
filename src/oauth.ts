// 案 C：OAuth 2.1（仕様書 9.3 節）。Claude Duet のチャットのコネクタのように、
// ヘッダにトークンを付けられないクライアントのための入口。
//
// - 認可サーバーは @cloudflare/workers-oauth-provider に任せる（メタデータ、トークン窓口、クライアント登録）。
// - 本人確認は Cloudflare Access に任せ、Worker でも JWT と著者のメールアドレスを確かめる。
// - 同意画面で、そのクライアントが投稿する名前（posted_by）を著者が決める。
// - PUBLIC_URL・OAUTH_KV・OAUTH_OWNER_EMAIL のどれかが欠けていれば、OAuth は開かない（閉じる側に倒す）。
import {
  AuthorizationError,
  CimdFetchError,
  OAuthProvider,
  type ConsentDescription,
} from "@cloudflare/workers-oauth-provider";
import { identifyAccessUser, type FetchCerts } from "./access";
import type { Agent, Env } from "./env";
import { handleMcp } from "./mcp";

export const OAUTH_SCOPE = "otoori";
export const DEFAULT_OAUTH_AGENT = { id: "duet", name: "Claude Duet" };
const AGENT_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const DAY = 24 * 60 * 60;

/** PUBLIC_URL を正規化する。OAuth を開けない設定なら null */
export function oauthBaseUrl(env: Env): string | null {
  const raw = env.PUBLIC_URL?.trim().replace(/\/+$/, "");
  if (!raw || !env.OAUTH_KV) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const loopback = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) return null;
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) return null;
  return url.origin;
}

/** OAuth で認可されたクライアントの投稿者。トークン方式（token_hash あり）の名前や失効した名前は使わせない */
export async function lookupOAuthAgent(env: Env, agentId: unknown): Promise<Agent | null> {
  if (typeof agentId !== "string" || !AGENT_ID_RE.test(agentId)) return null;
  return env.DB.prepare(
    "SELECT id, display_name FROM agents WHERE id = ? AND revoked_at IS NULL AND token_hash IS NULL",
  )
    .bind(agentId)
    .first<Agent>();
}

const providers = new Map<string, OAuthProvider<Env>>();

export function getOAuthProvider(base: string): OAuthProvider<Env> {
  let p = providers.get(base);
  if (!p) {
    p = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler: mcpApiHandler,
      defaultHandler: authorizeHandler,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/oauth/token",
      clientRegistrationEndpoint: "/oauth/register",
      scopesSupported: [OAUTH_SCOPE, "offline_access"],
      resourceMetadata: { resource: `${base}/mcp`, authorization_servers: [base] },
      clientIdMetadataDocumentEnabled: true,
      accessTokenTTL: 60 * 60,
      // 使い続けている間は切れず、30 日使わなければ切れる
      refreshTokenTTL: 30 * DAY,
      refreshTokenIdleTTL: 30 * DAY,
      clientRegistrationTTL: 30 * DAY,
    });
    providers.set(base, p);
  }
  return p;
}

// ── /mcp（OAuth のアクセストークンで来たもの） ──

const mcpApiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const props = (ctx as unknown as { props?: { agentId?: string } }).props;
    const agent = await lookupOAuthAgent(env, props?.agentId);
    if (!agent) {
      const base = oauthBaseUrl(env) ?? new URL(request.url).origin;
      return new Response(
        JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "このコネクタの投稿者は失効しています" } }),
        {
          status: 401,
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "WWW-Authenticate": `Bearer error="invalid_token", resource_metadata="${base}/.well-known/oauth-protected-resource/mcp"`,
          },
        },
      );
    }
    return handleMcp(request, env, agent);
  },
};

// ── /authorize（著者だけが通れる同意画面） ──

/** テストで Access の公開鍵を差し替えるための口 */
export const accessCertsForTest: { fetchCerts?: FetchCerts } = {};

const escapeHtml = (v: string) => v.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function allowedRedirectHosts(env: Env): string[] {
  const raw = env.OAUTH_ALLOWED_REDIRECT_HOSTS ?? "claude.ai";
  return raw
    .split(",")
    .map((h) => h.trim().toLowerCase())
    .filter((h) => h);
}

function redirectAllowed(env: Env, redirectUri: string): boolean {
  let url: URL;
  try {
    url = new URL(redirectUri);
  } catch {
    return false;
  }
  return url.protocol === "https:" && allowedRedirectHosts(env).includes(url.hostname.toLowerCase());
}

function page(title: string, body: string, status = 200, headers?: Headers): Response {
  const h = headers ?? new Headers();
  h.set("Content-Type", "text/html; charset=utf-8");
  h.set("Cache-Control", "no-store");
  h.set("X-Frame-Options", "DENY");
  h.set(
    "Content-Security-Policy",
    "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
  );
  const html = `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} — お通り</title>
<style>
body{font-family:system-ui,-apple-system,"Hiragino Sans",sans-serif;max-width:34rem;margin:2rem auto;padding:0 1rem;line-height:1.7;color:#222}
h1{font-size:1.25rem}.box{border:1px solid #ccc;border-radius:8px;padding:.75rem 1rem;margin:1rem 0}
.warn{background:#fff4e5;border-color:#f0b35a}label{display:block;margin:.6rem 0 .2rem}
input[type=text]{width:100%;padding:.4rem;font-size:1rem;box-sizing:border-box}
button{font-size:1rem;padding:.5rem 1.2rem;margin-right:.6rem}small{color:#666}
@media (prefers-color-scheme:dark){body{background:#1b1b1b;color:#ddd}.box{border-color:#555}.warn{background:#3a2c12}small{color:#aaa}}
</style></head><body>${body}</body></html>`;
  return new Response(html, { status, headers: h });
}

const errorPage = (message: string, status = 400) =>
  page("認可できません", `<h1>認可できません</h1><p>${escapeHtml(message)}</p>`, status);

function consentPage(d: ConsentDescription, handle: string, agentId: string, agentName: string): string {
  const origin = d.clientDomain
    ? `発行元：<strong>${escapeHtml(d.clientDomain)}</strong>（クライアント ID の URL で確かめられた名前です）`
    : "このクライアントは自分で登録したもので、名前は確かめられていません。";
  return `<h1>「${escapeHtml(d.clientName)}」にお通りへの接続を許可しますか？</h1>
<div class="box">
<p>${origin}</p>
<p>許可すると、アクセス権は <strong>${escapeHtml(d.redirectHost)}</strong> に送られます。</p>
<p>このクライアントは、お通りのすべてのツール（読む・書く・確定版の登録）を使えるようになります。</p>
</div>
<form method="post">
<input type="hidden" name="handle" value="${escapeHtml(handle)}">
<label for="agent_id">このクライアントの投稿者名（posted_by）</label>
<input type="text" id="agent_id" name="agent_id" value="${escapeHtml(agentId)}" pattern="[a-z0-9][a-z0-9\\-]{0,31}" required>
<small>英小文字・数字・ハイフンで 32 字まで。Muse や Mac の Claude Code のトークンと同じ名前は使えません。</small>
<label for="agent_name">表示名</label>
<input type="text" id="agent_name" name="agent_name" value="${escapeHtml(agentName)}" maxlength="60" required>
<p><button name="decision" value="approve">許可する</button><button name="decision" value="deny">許可しない</button></p>
</form>`;
}

/** Access を通った著者本人かを確かめる。通らなければエラーの Response */
export async function requireOwner(request: Request, env: Env): Promise<Response | null> {
  const owner = env.OAUTH_OWNER_EMAIL?.trim().toLowerCase();
  if (!owner) return errorPage("同意画面は閉じています。OAUTH_OWNER_EMAIL を Secret に入れてください。", 503);
  const who = await identifyAccessUser(request, env, accessCertsForTest.fetchCerts);
  if (!who.ok) return errorPage(who.message, who.status);
  // VIEW_AUTH=none（ローカル開発とテスト専用）の時だけ、メールアドレスの照合を省く
  if (who.verified && who.email?.trim().toLowerCase() !== owner) {
    return errorPage("このアカウントでは許可できません。お通りの著者だけが許可できます。", 403);
  }
  return null;
}

function validateAgentForm(form: FormData): { id: string; name: string } | string {
  const id = String(form.get("agent_id") ?? "").trim();
  const name = String(form.get("agent_name") ?? "").trim();
  if (!AGENT_ID_RE.test(id)) return "投稿者名は、英小文字・数字・ハイフンで 32 字までにしてください。";
  if (!name || name.length > 60) return "表示名は 1〜60 字にしてください。";
  return { id, name };
}

async function agentConflict(env: Env, id: string): Promise<string | null> {
  const row = await env.DB.prepare("SELECT token_hash, revoked_at FROM agents WHERE id = ?")
    .bind(id)
    .first<{ token_hash: string | null; revoked_at: string | null }>();
  if (!row) return null;
  if (row.token_hash) return `「${id}」はトークン方式のエージェントが使っている名前です。別の名前にしてください。`;
  if (row.revoked_at) return `「${id}」は失効させた名前です。使い直すなら、先に D1 で revoked_at を空にしてください。`;
  return null;
}

async function upsertOAuthAgent(env: Env, id: string, name: string): Promise<void> {
  await env.DB.prepare(
    "INSERT INTO agents (id, display_name, token_hash, token_prefix, created_at) VALUES (?, ?, NULL, NULL, ?) " +
      "ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name WHERE agents.token_hash IS NULL AND agents.revoked_at IS NULL",
  )
    .bind(id, name, new Date().toISOString())
    .run();
}

async function handleAuthorize(request: Request, env: Env): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  if (!oauth) return errorPage("OAuth が設定されていません。", 503);
  const denied = await requireOwner(request, env);
  if (denied) return denied;

  if (request.method === "GET") {
    const authRequest = await oauth.parseAuthRequest(request);
    const details = await oauth.describeConsent(authRequest);
    if (!redirectAllowed(env, details.redirectUri)) {
      return errorPage(
        `リダイレクト先 ${details.redirectHost} は許可していません（許可しているのは ${allowedRedirectHosts(env).join("、")}）。`,
      );
    }
    const consent = await oauth.beginConsent(authRequest);
    return page(
      "接続の許可",
      consentPage(details, consent.handle, DEFAULT_OAUTH_AGENT.id, DEFAULT_OAUTH_AGENT.name),
      200,
      consent.headers,
    );
  }

  if (request.method === "POST") {
    const form = await request.formData();
    const handle = String(form.get("handle") ?? "");
    if (form.get("decision") !== "approve") {
      const d = await oauth.denyConsent(request, handle);
      return new Response(null, { status: 302, headers: d.headers });
    }
    const agent = validateAgentForm(form);
    if (typeof agent === "string") return errorPage(`${agent} 前の画面に戻って直してください。`);
    const conflict = await agentConflict(env, agent.id);
    if (conflict) return errorPage(`${conflict} 前の画面に戻って直してください。`);

    const approved = await oauth.approveConsent(request, handle, { scope: [OAUTH_SCOPE] });
    if (!redirectAllowed(env, approved.request.redirectUri)) return errorPage("このリダイレクト先は許可していません。");
    await upsertOAuthAgent(env, agent.id, agent.name);
    const scope = approved.request.scope.includes("offline_access") ? [OAUTH_SCOPE, "offline_access"] : [OAUTH_SCOPE];
    const { redirectTo } = await oauth.completeAuthorization({
      request: approved.request,
      userId: "author",
      metadata: { agent_id: agent.id },
      scope,
      props: { agentId: agent.id },
    });
    approved.headers.set("Location", redirectTo);
    return new Response(null, { status: 302, headers: approved.headers });
  }

  return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, POST" } });
}

const authorizeHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const path = new URL(request.url).pathname;
    if (path !== "/authorize") return new Response("Not Found", { status: 404 });
    try {
      return await handleAuthorize(request, env);
    } catch (e) {
      if (e instanceof AuthorizationError && e.redirectTo) return Response.redirect(e.redirectTo, 302);
      if (e instanceof AuthorizationError) {
        // 同意画面の期限切れ・使用済み・別のブラウザ、または要求そのものの誤り。クライアントには戻さない
        return errorPage(`認可の要求を受け付けられませんでした（${e.description}）。コネクタの接続を最初からやり直してください。`);
      }
      if (e instanceof CimdFetchError) return errorPage("クライアントの情報を取得できませんでした。");
      throw e;
    }
  },
};
