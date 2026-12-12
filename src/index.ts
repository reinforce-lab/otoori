// お通り：Cloudflare Worker の入口
//   /mcp     MCP（Streamable HTTP・ステートレス・JSON 応答）。トークンで守る
//   /api/... 素の HTTP の窓口（MCP と同じ処理）。トークンで守る
//   /view/.. 読み取り専用ページ。Cloudflare Access の内側に置く
//   /skill, /skills/.. エージェント向けの手引き（スキル）。リポジトリで公開している SKILL.md と同じ中身なので、トークンなしで読める
import { handleApi } from "./api";
import type { Env } from "./env";
import { handleMcp } from "./mcp";
import { handleSkillHttp } from "./skill-http";
import { handleView } from "./view";

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === "/mcp" || path === "/mcp/") return await handleMcp(request, env);
      if (path.startsWith("/api/")) return await handleApi(request, env, url);
      if (path === "/view" || path.startsWith("/view/")) return await handleView(request, env, url);
      if (path === "/") return Response.redirect(new URL("/view", url).toString(), 302);
      if (path === "/healthz") return new Response("ok");
      if (path === "/skill" || path === "/skill/" || path.startsWith("/skills/")) return await handleSkillHttp(request, path);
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
