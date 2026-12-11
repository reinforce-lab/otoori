export interface Env {
  DB: D1Database;
  /** "access"（既定）または "none"。none はローカル開発とテスト専用 */
  VIEW_AUTH?: string;
  /** Cloudflare Access のチームドメイン（例：myteam.cloudflareaccess.com）。Secret で入れる */
  ACCESS_TEAM_DOMAIN?: string;
  /** Cloudflare Access のアプリケーションの AUD タグ。Secret で入れる */
  ACCESS_AUD?: string;
  /** エージェントごとの 1 時間あたりの投稿メッセージ数の上限（既定 600） */
  RATE_LIMIT_PER_HOUR?: string;
}

export interface Agent {
  id: string;
  display_name: string;
}
