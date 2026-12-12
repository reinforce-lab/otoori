// お通り：Cloudflare Worker の入口
//   /mcp     MCP（Streamable HTTP・ステートレス・JSON 応答）。ベアラートークン（案 A）か OAuth のアクセストークン（案 C）で守る
//   /api/... 素の HTTP の窓口（MCP と同じ処理）。ベアラートークンで守る
//   /view/.. 読み取り専用ページ。Cloudflare Access の内側に置く
//   /skill, /skills/.. エージェント向けの手引き（スキル）。リポジトリで公開している SKILL.md と同じ中身なので、トークンなしで読める
//   /authorize, /oauth/*, /.well-known/oauth-*  案 C の認可サーバー（OAuth を設定した時だけ開く）
import { handleApi } from "./api";
import type { Env } from "./env";
import { handleMcp } from "./mcp";
import { getOAuthProvider, oauthBaseUrl } from "./oauth";
import { handleSkillHttp } from "./skill-http";
import { handleView } from "./view";

const OTR_BEARER = /^Bearer\s+otr_/i;

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      const base = oauthBaseUrl(env);
      if (path === "/mcp" || path === "/mcp/") {
        // 案 A のトークン、POST 以外、OAuth を設定していない時は、今までどおりの入口
        if (!base || request.method !== "POST" || OTR_BEARER.test(request.headers.get("Authorization") ?? "")) {
          return await handleMcp(request, env);
        }
        // それ以外（トークンなし・OAuth のトークン）は認可サーバーに任せる。トークンなしなら 401 と resource_metadata を返す
        return await getOAuthProvider(base).fetch(request, env, ctx);
      }
      if (path.startsWith("/api/")) return await handleApi(request, env, url);
      if (path === "/view" || path.startsWith("/view/")) return await handleView(request, env, url);
      if (path === "/") return Response.redirect(new URL("/view", url).toString(), 302);
      if (path === "/healthz") return new Response("ok");
      if (path === "/skill" || path === "/skill/" || path.startsWith("/skills/")) return await handleSkillHttp(request, path);
      if (base) return await getOAuthProvider(base).fetch(request, env, ctx);
      return new Response("Not Found", { status: 404 });
    } catch (e) {
      console.error("unhandled", e);
      return new Response(JSON.stringify({ error: { code: "internal_error", message: "サーバー内部のエラーです" } }), {
        status: 500,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      });
    }
  },
} satisfies ExportedHandler<Env>;
