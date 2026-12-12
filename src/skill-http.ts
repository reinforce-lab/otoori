// スキルを素の HTTP でも配る（Issue #3）。MCP の Skills 拡張を読めないエージェントや、curl で手引きを取りたい時のため。
//   GET /skill                    お通りの SKILL.md
//   GET /skills/otoori/SKILL.md   skill://otoori/SKILL.md と同じファイル（パスは skill:// の URI に合わせる）
// 版は ETag（中身の SHA-256。skills/list のマニフェストの digest と同じ値）で表す。If-None-Match には 304 を返す。
import { skillFileForPath } from "./skills";

export async function handleSkillHttp(request: Request, path: string): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET, HEAD" } });
  }
  const file = await skillFileForPath(path);
  if (!file) return new Response("Not Found", { status: 404 });
  const etag = `"${file.digest}"`;
  const headers = {
    "Content-Type": `${file.mimeType}; charset=utf-8`,
    ETag: etag,
    "Cache-Control": "public, max-age=300",
    "X-Content-Type-Options": "nosniff",
  };
  const inm = request.headers.get("If-None-Match");
  if (inm && inm.split(",").some((t) => t.trim().replace(/^W\//, "") === etag)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(request.method === "HEAD" ? null : file.bytes, {
    headers: { ...headers, "Content-Length": String(file.bytes.byteLength) },
  });
}
