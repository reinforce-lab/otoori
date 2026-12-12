import { describe, expect, it } from "vitest";
import { accessCertsForTest, oauthBaseUrl, requireOwner } from "../src/oauth";
import type { Env } from "../src/env";
import { callOk, fetchWorker, makeAgent, testEnv } from "./helpers";

const BASE = "https://otoori.test";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

function b64url(bytes: ArrayBuffer | Uint8Array): string {
  const u = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let s = "";
  for (const b of u) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
  return { verifier, challenge };
}

async function register(redirect = CALLBACK) {
  const res = await fetchWorker("/oauth/register", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      client_name: "Claude",
      redirect_uris: [redirect],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
    }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { client_id: string }).client_id;
}

function authorizeUrl(clientId: string, challenge: string, redirect = CALLBACK, scope = "otoori offline_access") {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    redirect_uri: redirect,
    code_challenge: challenge,
    code_challenge_method: "S256",
    state: "st-123",
    scope,
    resource: `${BASE}/mcp`,
  });
  return `/authorize?${q}`;
}

const cookiesOf = (res: Response) =>
  res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

/** 同意画面を開き、フォームの handle と束縛用のクッキーを返す */
async function openConsent(clientId: string, challenge: string) {
  const res = await fetchWorker(authorizeUrl(clientId, challenge));
  expect(res.status).toBe(200);
  const html = await res.text();
  const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1];
  expect(handle).toBeTruthy();
  return { html, handle: handle!, cookie: cookiesOf(res), res };
}

async function submitConsent(handle: string, cookie: string, fields: Record<string, string>) {
  return fetchWorker("/authorize", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Cookie: cookie, Origin: BASE },
    body: new URLSearchParams({ handle, ...fields }).toString(),
    redirect: "manual",
  });
}

async function token(params: Record<string, string>) {
  return fetchWorker("/oauth/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(params).toString(),
  });
}

/** 登録から同意、トークンの受け取りまでを通す */
async function connect(agentId = "duet", agentName = "Claude Duet") {
  const clientId = await register();
  const { verifier, challenge } = await pkce();
  const { handle, cookie } = await openConsent(clientId, challenge);
  const res = await submitConsent(handle, cookie, { decision: "approve", agent_id: agentId, agent_name: agentName });
  expect(res.status).toBe(302);
  const loc = new URL(res.headers.get("Location")!);
  expect(`${loc.origin}${loc.pathname}`).toBe(CALLBACK);
  expect(loc.searchParams.get("state")).toBe("st-123");
  const code = loc.searchParams.get("code")!;
  const tr = await token({
    grant_type: "authorization_code",
    code,
    client_id: clientId,
    redirect_uri: CALLBACK,
    code_verifier: verifier,
    resource: `${BASE}/mcp`,
  });
  expect(tr.status).toBe(200);
  const body = (await tr.json()) as { access_token: string; refresh_token?: string; token_type: string };
  expect(body.token_type.toLowerCase()).toBe("bearer");
  return { clientId, ...body };
}

describe("案 C：OAuth 2.1（仕様書 9.3 節）", () => {
  it("トークンなしの /mcp は 401 と resource_metadata を返す（Claude のコネクタが認可を始める合図）", async () => {
    const res = await fetchWorker("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain("resource_metadata=");
  });

  it("保護リソースと認可サーバーのメタデータを出す", async () => {
    const pr = (await (await fetchWorker("/.well-known/oauth-protected-resource/mcp")).json()) as any;
    expect(pr.resource).toBe(`${BASE}/mcp`);
    expect(pr.authorization_servers[0]).toBe(BASE);

    const as = (await (await fetchWorker("/.well-known/oauth-authorization-server")).json()) as any;
    expect(as.issuer).toBe(BASE);
    expect(as.authorization_endpoint).toBe(`${BASE}/authorize`);
    expect(as.token_endpoint).toBe(`${BASE}/oauth/token`);
    expect(as.registration_endpoint).toBe(`${BASE}/oauth/register`);
    expect(as.code_challenge_methods_supported).toContain("S256");
    expect(as.scopes_supported).toEqual(expect.arrayContaining(["otoori", "offline_access"]));
    // Claude は CIMD を、この 2 つが揃った時だけ使う（揃わなければ DCR）
    expect(as.client_id_metadata_document_supported).toBe(true);
    expect(as.token_endpoint_auth_methods_supported).toContain("none");
  });

  it("同意画面：クライアント名とリダイレクト先を出し、既定の投稿者名は duet", async () => {
    const clientId = await register();
    const { challenge } = await pkce();
    const { html, res } = await openConsent(clientId, challenge);
    expect(html).toContain("claude.ai");
    expect(html).toContain('value="duet"');
    expect(res.headers.get("Content-Security-Policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
  });

  it("許可すると、そのトークンの投稿は同意画面で決めた名前で記録され、ベアラー方式とも並んで使える", async () => {
    const t = await connect("duet", "Claude Duet");
    const mcp = (method: string, params?: unknown) =>
      fetchWorker("/mcp", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json, text/event-stream",
          Authorization: `Bearer ${t.access_token}`,
        },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      });
    expect((await mcp("ping")).status).toBe(200);
    const r = (await (await mcp("tools/call", { name: "append", arguments: { messages: [{ speaker: "agent", body: "チャットから", occurred_at: new Date().toISOString() }], venue: "Duet / テスト" } })).json()) as any;
    expect(r.result.isError).toBeFalsy();
    const seq = r.result.structuredContent.last_seq;

    const muse = await makeAgent("muse-oauth-test", "Muse");
    const read = await callOk(muse.token, "read", { limit: 50 });
    const mine = read.messages.find((m: any) => m.body === "チャットから");
    expect(mine.posted_by).toBe("duet");
    expect(seq).toBeDefined();

    const row = await testEnv.DB.prepare("SELECT display_name, token_hash FROM agents WHERE id = 'duet'").first<any>();
    expect(row).toEqual({ display_name: "Claude Duet", token_hash: null });
  });

  it("リフレッシュトークンで新しいアクセストークンを受け取れる", async () => {
    const t = await connect("duet-refresh");
    expect(t.refresh_token).toBeTruthy();
    const res = await token({ grant_type: "refresh_token", refresh_token: t.refresh_token!, client_id: t.clientId });
    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.access_token).not.toBe(t.access_token);
    expect(body.refresh_token).toBeTruthy();
    expect(body.refresh_token).not.toBe(t.refresh_token);
  });

  it("投稿者を失効させると、OAuth のトークンも使えなくなる", async () => {
    const t = await connect("duet-revoke");
    await testEnv.DB.prepare("UPDATE agents SET revoked_at = ? WHERE id = 'duet-revoke'").bind(new Date().toISOString()).run();
    const res = await fetchWorker("/mcp", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${t.access_token}` },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
    });
    expect(res.status).toBe(401);
    expect(res.headers.get("WWW-Authenticate")).toContain('error="invalid_token"');
  });

  it("トークン方式のエージェント名は選べない。不正な名前も弾き、その時は handle を消費しない", async () => {
    await makeAgent("taken-bearer", "Muse");
    const clientId = await register();
    const { challenge } = await pkce();
    const { handle, cookie } = await openConsent(clientId, challenge);
    const r1 = await submitConsent(handle, cookie, { decision: "approve", agent_id: "taken-bearer", agent_name: "x" });
    expect(r1.status).toBe(400);
    expect(await r1.text()).toContain("トークン方式");
    const r2 = await submitConsent(handle, cookie, { decision: "approve", agent_id: "Bad Name", agent_name: "x" });
    expect(r2.status).toBe(400);
    const r3 = await submitConsent(handle, cookie, { decision: "approve", agent_id: "duet-ok", agent_name: "ok" });
    expect(r3.status).toBe(302);
  });

  it("許可しないと access_denied でクライアントに戻す", async () => {
    const clientId = await register();
    const { challenge } = await pkce();
    const { handle, cookie } = await openConsent(clientId, challenge);
    const res = await submitConsent(handle, cookie, { decision: "deny" });
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("Location")!).searchParams.get("error")).toBe("access_denied");
  });

  it("束縛用のクッキーがない（別のブラウザからの）送信は通さない", async () => {
    const clientId = await register();
    const { challenge } = await pkce();
    const { handle } = await openConsent(clientId, challenge);
    const res = await submitConsent(handle, "", { decision: "approve", agent_id: "duet-csrf", agent_name: "x" });
    expect(res.status).toBe(400);
    expect(await testEnv.DB.prepare("SELECT id FROM agents WHERE id = 'duet-csrf'").first()).toBeNull();
  });

  it("許可していないリダイレクト先には同意画面を出さない", async () => {
    const evil = "https://evil.example/callback";
    const clientId = await register(evil);
    const { challenge } = await pkce();
    const res = await fetchWorker(authorizeUrl(clientId, challenge, evil));
    expect(res.status).toBe(400);
    expect(await res.text()).not.toContain('name="handle"');
  });

  it("同意画面は、Access の JWT の email が著者のものでなければ通さない", async () => {
    const pair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
    const team = "t.cloudflareaccess.com";
    accessCertsForTest.fetchCerts = async () => [{ kid: "k1", kty: "RSA", n: jwk.n!, e: jwk.e! }];
    const enc = (o: unknown) => b64url(new TextEncoder().encode(JSON.stringify(o)));
    const sign = async (payload: Record<string, unknown>) => {
      const head = `${enc({ alg: "RS256", kid: "k1" })}.${enc(payload)}`;
      const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(head));
      return `${head}.${b64url(sig)}`;
    };
    const now = Math.floor(Date.now() / 1000);
    const claims = (email: string) => ({ aud: ["aud-view"], iss: `https://${team}`, exp: now + 600, email });
    const env = {
      ...testEnv,
      VIEW_AUTH: "access",
      ACCESS_TEAM_DOMAIN: team,
      ACCESS_AUD: "aud-other, aud-view",
      OAUTH_OWNER_EMAIL: "Author@Example.com",
    } as Env;
    const req = (jwt?: string) =>
      new Request(`${BASE}/authorize`, { headers: jwt ? { "Cf-Access-Jwt-Assertion": jwt } : {} });
    try {
      expect(await requireOwner(req(await sign(claims("author@example.com"))), env)).toBeNull();
      expect((await requireOwner(req(await sign(claims("someone@example.com"))), env))!.status).toBe(403);
      expect((await requireOwner(req(), env))!.status).toBe(403);
      expect((await requireOwner(req(await sign(claims("author@example.com"))), { ...env, OAUTH_OWNER_EMAIL: "" }))!.status).toBe(503);
      expect((await requireOwner(req(await sign(claims("author@example.com"))), { ...env, ACCESS_AUD: "" }))!.status).toBe(503);
    } finally {
      accessCertsForTest.fetchCerts = undefined;
    }
  });

  it("PUBLIC_URL・KV のどちらかが欠けていれば OAuth は開かない", () => {
    const kv = testEnv.OAUTH_KV;
    expect(oauthBaseUrl({ ...testEnv, PUBLIC_URL: "https://x.example/" } as Env)).toBe("https://x.example");
    expect(oauthBaseUrl({ ...testEnv, PUBLIC_URL: undefined } as Env)).toBeNull();
    expect(oauthBaseUrl({ ...testEnv, OAUTH_KV: undefined } as Env)).toBeNull();
    expect(oauthBaseUrl({ ...testEnv, PUBLIC_URL: "http://x.example" } as Env)).toBeNull();
    expect(oauthBaseUrl({ ...testEnv, PUBLIC_URL: "https://x.example/sub" } as Env)).toBeNull();
    expect(kv).toBeDefined();
  });
});
