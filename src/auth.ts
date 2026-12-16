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
  return lookupToken(env, match[1]);
}

/** トークン文字列からエージェントを引く（形式チェックとハッシュ照合は提示経路に依らず共通） */
async function lookupToken(env: Env, token: string): Promise<Agent> {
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

/** peek トークン専用の提示ヘッダ（GET /api/peek-min でのみ使う） */
export const PEEK_TOKEN_HEADER = "X-Otoori-Peek-Token";

/**
 * /api/peek-min 専用の提示経路。peek スコープのトークンだけをこのヘッダで受ける。
 *
 * なぜ Authorization と別経路が要るのか：一部のエージェント実行環境では、コネクタとして
 * 登録済みのホスト宛のリクエストで Authorization ヘッダが中継層に上書きされ、ファイルに
 * 置いたトークンをスクリプトがそのまま提示しても認証を通らない（実測：正しいトークンでも
 * 401 になる一方、コネクタの資格情報の仕組み経由で提示した本体トークンは通る）。
 * 見張りスクリプトはコネクタの仕組みを通せないので、衝突しない専用ヘッダを用意する。
 * 本体（full）トークンはこの経路では通さない（提示経路を peek 専用に閉じる）。
 */
export async function resolvePeekAgent(request: Request, env: Env): Promise<Agent> {
  const token = (request.headers.get(PEEK_TOKEN_HEADER) ?? "").trim();
  const agent = await lookupToken(env, token);
  if (agent.scope !== "peek") throw unauthorized("トークンが正しくないか、失効しています");
  return agent;
}

function unauthorized(message: string) {
  return new OtooriError("unauthorized", message, 401);
}
