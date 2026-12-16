import type { Agent, Env } from "./env";
import { OtooriError } from "./errors";
import { sha256Hex } from "./util";

/**
 * 認証の判定はこの 1 か所に閉じ込める（仕様書 9.1 節）。
 * 投稿者名 posted_by は、必ずトークンからサーバーが決める。
 * 今は案 A（自前の静的ベアラートークン。D1 にはハッシュだけを置く）を受け付ける。
 * 案 C（OAuth 2.1）を足す時は、ここにアクセストークンの検証を足す。
 */
export async function resolveAgent(request: Request, env: Env): Promise<Agent> {
  const header = request.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  if (!match) throw unauthorized("Authorization: Bearer <token> ヘッダが必要です");
  const token = match[1];
  if (!token.startsWith("otr_") || token.length > 200) throw unauthorized("トークンが正しくありません");
  const hash = await sha256Hex(token);
  const agent = await env.DB.prepare(
    "SELECT id, display_name, scope, for_agent FROM agents WHERE token_hash = ? AND revoked_at IS NULL",
  )
    .bind(hash)
    .first<Agent>();
  if (!agent) throw unauthorized("トークンが正しくないか、失効しています");
  return agent;
}

function unauthorized(message: string) {
  return new OtooriError("unauthorized", message, 401);
}
