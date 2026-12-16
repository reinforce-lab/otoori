import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";

export interface Env {
  DB: D1Database;
  /** "access"（既定）または "none"。none はローカル開発とテスト専用（/view と /authorize の Access 検証を外す） */
  VIEW_AUTH?: string;
  /** Cloudflare Access のチームドメイン（例：myteam.cloudflareaccess.com）。Secret で入れる */
  ACCESS_TEAM_DOMAIN?: string;
  /** Cloudflare Access のアプリケーションの AUD タグ。複数のアプリケーションを使う時はカンマ区切り。Secret で入れる */
  ACCESS_AUD?: string;
  /** エージェントごとの 1 時間あたりの投稿メッセージ数の上限（既定 600） */
  RATE_LIMIT_PER_HOUR?: string;

  // ── 案 C（OAuth 2.1）。仕様書 9.3 節。PUBLIC_URL と OAUTH_KV と OAUTH_OWNER_EMAIL が揃った時だけ開く ──
  /** この Worker の公開 URL（例：https://otoori.example.workers.dev）。MCP の resource は `${PUBLIC_URL}/mcp` */
  PUBLIC_URL?: string;
  /** OAuth のクライアント・認可・トークン（ハッシュ）を置く KV */
  OAUTH_KV?: KVNamespace;
  /** 同意してよい著者のメールアドレス（Cloudflare Access の JWT の email と照らす）。Secret で入れる */
  OAUTH_OWNER_EMAIL?: string;
  /** トークンを送ってよいリダイレクト先のホスト名。カンマ区切り。既定は claude.ai */
  OAUTH_ALLOWED_REDIRECT_HOSTS?: string;
  /** workers-oauth-provider が defaultHandler と apiHandler の env に入れるヘルパー */
  OAUTH_PROVIDER?: OAuthHelpers;
}

export interface Agent {
  id: string;
  display_name: string;
  /** トークンのスコープ。'full'（既定）は全可、'peek' は GET /api/peek-min のみ可。OAuth 由来は未設定＝ 'full' 扱い */
  scope?: string | null;
  /** scope='peek' の時に「自分」として判定するエージェント id。NULL ならトークン自身 */
  for_agent?: string | null;
}
