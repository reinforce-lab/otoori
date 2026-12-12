// 閲覧ページ（/view）を守る、Cloudflare Access の JWT の検証（仕様書 7.4 節）。
// Access の設定漏れで閲覧ページが外に出ないよう、Worker の側でも確かめる（多重の守り）。
import type { Env } from "./env";

interface Jwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
  alg?: string;
}

interface CertsCache {
  at: number;
  keys: Jwk[];
}

let certsCache: CertsCache | null = null;
const CERTS_TTL_MS = 10 * 60 * 1000;

export type FetchCerts = (teamDomain: string) => Promise<Jwk[]>;

export const fetchAccessCerts: FetchCerts = async (teamDomain) => {
  if (certsCache && Date.now() - certsCache.at < CERTS_TTL_MS) return certsCache.keys;
  const res = await fetch(`https://${teamDomain}/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`Access の公開鍵を取得できません（${res.status}）`);
  const body = (await res.json()) as { keys?: Jwk[] };
  certsCache = { at: Date.now(), keys: body.keys ?? [] };
  return certsCache.keys;
};

function b64urlToBytes(s: string): Uint8Array {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64urlJson(s: string): Record<string, unknown> {
  return JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));
}

/** RS256 の Access JWT を検証する。通れば payload、通らなければ null */
export async function verifyAccessJwt(
  token: string,
  opts: { teamDomain: string; aud: string | string[]; fetchCerts?: FetchCerts; now?: number },
): Promise<Record<string, unknown> | null> {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  let header: Record<string, unknown>;
  let payload: Record<string, unknown>;
  try {
    header = b64urlJson(parts[0]);
    payload = b64urlJson(parts[1]);
  } catch {
    return null;
  }
  if (header.alg !== "RS256" || typeof header.kid !== "string") return null;
  const keys = await (opts.fetchCerts ?? fetchAccessCerts)(opts.teamDomain);
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return null;
  const key = await crypto.subtle.importKey(
    "jwk",
    { kty: jwk.kty, n: jwk.n, e: jwk.e, alg: "RS256", ext: true },
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
    false,
    ["verify"],
  );
  const ok = await crypto.subtle.verify(
    "RSASSA-PKCS1-v1_5",
    key,
    b64urlToBytes(parts[2]),
    new TextEncoder().encode(`${parts[0]}.${parts[1]}`),
  );
  if (!ok) return null;
  const now = Math.floor((opts.now ?? Date.now()) / 1000);
  if (typeof payload.exp !== "number" || payload.exp < now) return null;
  if (typeof payload.nbf === "number" && payload.nbf > now + 60) return null;
  const aud = payload.aud;
  const wanted = (Array.isArray(opts.aud) ? opts.aud : [opts.aud]).filter((a) => a);
  const audOk = wanted.some((w) => (Array.isArray(aud) ? aud.includes(w) : aud === w));
  if (!audOk) return null;
  if (payload.iss !== `https://${opts.teamDomain}`) return null;
  return payload;
}

export type ViewGate = { ok: true } | { ok: false; status: number; message: string };

/**
 * Cloudflare Access を通ってきたリクエストかを確かめ、通れば JWT の email を返す。
 * VIEW_AUTH=none（ローカル開発とテスト専用）の時は検証せず、email は返さない。
 * 設定が足りない時は閉じる側に倒す。閲覧ページ（7.4 節）と OAuth の同意画面（9.3 節）で共用する。
 */
export async function identifyAccessUser(
  request: Request,
  env: Env,
  fetchCerts?: FetchCerts,
): Promise<{ ok: true; email?: string; verified: boolean } | { ok: false; status: number; message: string }> {
  const mode = (env.VIEW_AUTH ?? "access").trim();
  if (mode === "none") return { ok: true, verified: false };
  if (mode !== "access") return { ok: false, status: 500, message: "VIEW_AUTH の値が正しくありません（access か none）" };
  const teamDomain = env.ACCESS_TEAM_DOMAIN?.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
  const aud = (env.ACCESS_AUD ?? "").split(",").map((a) => a.trim()).filter((a) => a);
  if (!teamDomain || !aud.length) {
    return {
      ok: false,
      status: 503,
      message: "閉じています。Cloudflare Access を設定し、ACCESS_TEAM_DOMAIN と ACCESS_AUD を Secret に入れてください。",
    };
  }
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token) return { ok: false, status: 403, message: "Cloudflare Access を通っていないリクエストです" };
  let payload: Record<string, unknown> | null;
  try {
    payload = await verifyAccessJwt(token, { teamDomain, aud, fetchCerts });
  } catch {
    return { ok: false, status: 503, message: "Cloudflare Access の公開鍵を取得できませんでした" };
  }
  if (!payload) return { ok: false, status: 403, message: "Cloudflare Access のトークンを確かめられませんでした" };
  return { ok: true, verified: true, email: typeof payload.email === "string" ? payload.email : undefined };
}

/** 閲覧ページに入れてよいかを決める。設定が足りない時は閉じる側に倒す */
export async function checkViewAccess(request: Request, env: Env): Promise<ViewGate> {
  const r = await identifyAccessUser(request, env);
  if (!r.ok) {
    const message = r.status === 503 && r.message.startsWith("閉じています") ? "閲覧ページは" + r.message : r.message;
    return { ok: false, status: r.status, message };
  }
  return { ok: true };
}
