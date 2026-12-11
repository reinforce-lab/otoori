// 著者が眺める読み取り専用ページ（仕様書 7 章）。
// サーバーが HTML を組み立てて返し、小さな JavaScript を 1 つ足す。投稿フォームは置かない。
import MarkdownIt from "markdown-it";
import { checkViewAccess } from "./access";
import { isImageType } from "./blobs";
import type { Env } from "./env";
import { OtooriError } from "./errors";
import { blobsForMessages, getBlobBytes, getHead, listConfirmed, readConfirmed, type BlobRef, type ConfirmedReadResult, type MessageOut, type MessageRow } from "./store";
import { escapeHtml } from "./util";
import { VIEW_CSS, VIEW_JS } from "./view-assets";

const PAGE_SIZE = 50;
const FRAGMENT_MAX = 100;

// ---------------------------------------------------------------- Markdown

// 生の HTML は通さない（html: false）。エージェントの書いた文字列がページ上でスクリプトとして動かないようにする
const md = new MarkdownIt({ html: false, linkify: true, breaks: true });
const defaultNormalizeLink = md.normalizeLink.bind(md);
md.normalizeLink = (url: string) => {
  const m = /^blob:(b_[a-z0-9]+)$/.exec(url.trim());
  if (m) return `/view/blob/${m[1]}`;
  return defaultNormalizeLink(url);
};
// 画像の src は生のバイト列を指す
const defaultImage = md.renderer.rules.image!;
md.renderer.rules.image = (tokens, idx, options, env, self) => {
  const token = tokens[idx];
  const src = String(token.attrGet("src") ?? "");
  if (/^\/view\/blob\/b_[a-z0-9]+$/.test(src)) token.attrSet("src", `${src}/raw`);
  token.attrSet("loading", "lazy");
  return defaultImage(tokens, idx, options, env, self);
};
md.renderer.rules.link_open = (tokens, idx, options, _env, self) => {
  const href = String(tokens[idx].attrGet("href") ?? "");
  if (/^https?:\/\//i.test(href)) {
    tokens[idx].attrSet("target", "_blank");
    tokens[idx].attrSet("rel", "noopener noreferrer");
  }
  return self.renderToken(tokens, idx, options);
};

export const renderMarkdown = (src: string) => md.render(src);

// ---------------------------------------------------------------- 部品

const SECURITY_HEADERS: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "X-Frame-Options": "DENY",
  "Content-Security-Policy":
    "default-src 'none'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function html(body: string, status = 200, extra: Record<string, string> = {}) {
  return new Response(body, {
    status,
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", ...SECURITY_HEADERS, ...extra },
  });
}

function page(title: string, main: string, opts: { live?: boolean; lastSeq?: number } = {}) {
  const attrs = opts.live ? ` data-live="1" data-last-seq="${opts.lastSeq ?? 0}"` : "";
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><link rel="stylesheet" href="/view/assets/app.css"></head>
<body${attrs}>
<header class="top"><a class="brand" href="/view">お通り</a><nav><a href="/view">流れ</a><a href="/view/confirmed">確定版</a></nav></header>
<main>${main}</main>
<script src="/view/assets/app.js"></script>
</body></html>`;
}

// 話者名の前に付ける小さな記号。インライン SVG で描き、色は CSS のクラスで付ける（外部の画像は使わない）
// 形は話者ごとに固定：著者＝人の形、Muse＝ひし形、Claude Duet（Mac Studio）＝角の丸い四角に点ふたつ。
// 知らないエージェントは輪、その他の話者は点線の輪
const SYMBOLS: Record<string, string> = {
  author: `<circle cx="8" cy="8" r="8" fill="currentColor"/><circle cx="8" cy="6.2" r="2.4" fill="#fff"/><path d="M3.6 13.2a4.4 3.6 0 0 1 8.8 0z" fill="#fff"/>`,
  muse: `<path d="M8 .6 15.4 8 8 15.4.6 8z" fill="currentColor"/><path d="M8 5.2 10.8 8 8 10.8 5.2 8z" fill="#fff"/>`,
  "duet-macstudio": `<rect x=".5" y=".5" width="15" height="15" rx="4" fill="currentColor"/><circle cx="5.6" cy="8" r="1.9" fill="#fff"/><circle cx="10.4" cy="8" r="1.9" fill="#fff"/>`,
  agent: `<circle cx="8" cy="8" r="6.3" fill="none" stroke="currentColor" stroke-width="2.4"/>`,
  other: `<circle cx="8" cy="8" r="6.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-dasharray="2.6 2"/>`,
};

const KNOWN_AGENT_SYMBOLS = new Set(["muse", "duet-macstudio"]);

function speakerSymbol(m: { speaker: string; posted_by: string }) {
  const key =
    m.speaker === "human" ? "author" : m.speaker === "agent" ? (KNOWN_AGENT_SYMBOLS.has(m.posted_by) ? m.posted_by : "agent") : "other";
  return `<svg class="sym sym-${key}" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">${SYMBOLS[key]}</svg>`;
}

function speakerLabel(m: { speaker: string; posted_by: string }, names: Map<string, string>) {
  const agent = names.get(m.posted_by) ?? m.posted_by;
  const sym = speakerSymbol(m);
  if (m.speaker === "human") return `${sym}著者 <span class="via">via ${escapeHtml(agent)}</span>`;
  if (m.speaker === "agent") return `${sym}${escapeHtml(agent)}`;
  return `${sym}その他 <span class="via">via ${escapeHtml(agent)}</span>`;
}

function blobIcons(blobs: BlobRef[]) {
  if (!blobs.length) return "";
  const items = blobs
    .map((b) => {
      const href = `/view/blob/${escapeHtml(b.blob_id)}`;
      const label = escapeHtml(b.label);
      if (isImageType(b.content_type)) {
        return `<li><a class="blob image" href="${href}" title="${label}"><img src="${href}/raw" alt="${label}" loading="lazy"><span>${label}</span></a></li>`;
      }
      return `<li><a class="blob doc" href="${href}" title="${label}"><span class="icon" aria-hidden="true">📄</span><span>${label}</span></a></li>`;
    })
    .join("");
  return `<ul class="blobs">${items}</ul>`;
}

export function renderMessage(m: MessageOut, names: Map<string, string>) {
  const heading = m.heading ? `<div class="heading">${escapeHtml(m.heading)}</div>` : "";
  const time = `<time datetime="${escapeHtml(m.received_at)}">${escapeHtml(m.received_at)}</time>`;
  const occurred = m.occurred_at
    ? ` <span class="occurred" title="発話の時刻">（発話 <time datetime="${escapeHtml(m.occurred_at)}">${escapeHtml(m.occurred_at)}</time>）</span>`
    : "";
  const redactions = m.redactions ? ` <span class="redactions">差し替え ${m.redactions} か所</span>` : "";
  // 見た目はチャットの吹き出し：話者名と時刻を上に置き、見出しラベル・本文・添付を吹き出しに入れる
  return `<article class="msg speaker-${escapeHtml(m.speaker)}" id="m${m.seq}" data-seq="${m.seq}">
<div class="meta"><span class="who">${speakerLabel(m, names)}</span> ${time}${occurred}${redactions} <a class="seq" href="/view?before=${m.seq + 1}#m${m.seq}">#${m.seq}</a></div>
<div class="bubble">${heading}<div class="body md">${renderMarkdown(m.body ?? "")}</div>
${blobIcons(m.blobs)}</div>
</article>`;
}

async function agentNames(env: Env): Promise<Map<string, string>> {
  const { results } = await env.DB.prepare("SELECT id, display_name FROM agents").all<{ id: string; display_name: string }>();
  return new Map(results.map((r) => [r.id, r.display_name]));
}

async function loadRaw(env: Env, where: string, params: unknown[], order: "ASC" | "DESC", limit: number): Promise<MessageOut[]> {
  const { results } = await env.DB.prepare(
    `SELECT seq, posted_by, received_at, occurred_at, speaker, heading, body FROM messages ${where} ORDER BY seq ${order} LIMIT ?`,
  )
    .bind(...params, limit)
    .all<MessageRow>();
  const rows = order === "DESC" ? results.reverse() : results;
  const blobs = await blobsForMessages(
    env,
    rows.map((r) => r.seq),
  );
  return rows.map((r) => {
    const out: MessageOut = {
      seq: r.seq,
      posted_by: r.posted_by,
      received_at: r.received_at,
      speaker: r.speaker,
      body: r.body,
      blobs: blobs.get(r.seq) ?? [],
    };
    if (r.occurred_at) out.occurred_at = r.occurred_at;
    if (r.heading) out.heading = r.heading;
    return out;
  });
}

// ---------------------------------------------------------------- 画面

async function flowPage(env: Env, url: URL) {
  const beforeParam = url.searchParams.get("before");
  const before = beforeParam && /^\d{1,15}$/.test(beforeParam) ? Number(beforeParam) : null;
  const names = await agentNames(env);
  const head = await getHead(env);
  const msgs = before
    ? await loadRaw(env, "WHERE seq < ?", [before], "DESC", PAGE_SIZE)
    : await loadRaw(env, "", [], "DESC", PAGE_SIZE);
  const first = msgs[0]?.seq;
  const older =
    first && first > 1
      ? (await env.DB.prepare("SELECT 1 AS x FROM messages WHERE seq < ? LIMIT 1").bind(first).first())
        ? `<a class="older" href="/view?before=${first}">それより前を読む</a>`
        : ""
      : "";
  const newer = before ? `<a class="newer" href="/view">最新の流れへ</a>` : "";
  const empty = msgs.length ? "" : `<p class="empty">まだ書き込みはありません。</p>`;
  const list = msgs.map((m) => renderMessage(m, names)).join("\n");
  const main = `${older}<section id="flow" class="flow">${list}</section>${empty}${newer}`;
  const live = !before;
  return html(page("お通り", main, { live, lastSeq: live ? head : 0 }));
}

async function fragment(env: Env, url: URL) {
  const since = url.searchParams.get("since") ?? "";
  if (!/^\d{1,15}$/.test(since)) return html("", 400);
  const names = await agentNames(env);
  const msgs = await loadRaw(env, "WHERE seq > ?", [Number(since)], "ASC", FRAGMENT_MAX);
  const last = msgs.length ? msgs[msgs.length - 1].seq : Number(since);
  return html(msgs.map((m) => renderMessage(m, names)).join("\n"), 200, {
    "X-Otoori-Last-Seq": String(last),
    "X-Otoori-Has-More": msgs.length === FRAGMENT_MAX ? "1" : "0",
  });
}

async function confirmedListPage(env: Env) {
  const { confirmed } = await listConfirmed(env, 500);
  const rows = confirmed
    .map(
      (c) => `<tr><td><a href="/view/confirmed/${encodeURIComponent(c.label)}?version=${c.version}">${escapeHtml(c.label)}</a></td>
<td>第${c.version}版</td><td><time datetime="${c.range.from}">${c.range.from}</time> 〜 <time datetime="${c.range.to}">${c.range.to}</time></td>
<td>${c.message_count} 件</td><td>${escapeHtml(c.registered_by)}</td><td><time datetime="${c.registered_at}">${c.registered_at}</time></td></tr>`,
    )
    .join("");
  const main = confirmed.length
    ? `<h1>確定版</h1><table class="confirmed"><thead><tr><th>ラベル</th><th>版</th><th>範囲</th><th>件数</th><th>登録者</th><th>登録時刻</th></tr></thead><tbody>${rows}</tbody></table>`
    : `<h1>確定版</h1><p class="empty">確定版はまだありません。</p>`;
  return html(page("確定版 — お通り", main));
}

async function confirmedPage(env: Env, label: string, url: URL) {
  const version = url.searchParams.get("version");
  const cursor = url.searchParams.get("cursor");
  try {
    const r = (await readConfirmed(env, {
      label,
      version: version ?? undefined,
      cursor: cursor ?? undefined,
      limit: 500,
    })) as ConfirmedReadResult;
    const names = await agentNames(env);
    const versions =
      r.latest_version > 1
        ? `<p class="versions">版：${Array.from({ length: r.latest_version }, (_, i) => i + 1)
            .map((v) =>
              v === r.version
                ? `<strong>第${v}版</strong>`
                : `<a href="/view/confirmed/${encodeURIComponent(r.label)}?version=${v}">第${v}版</a>`,
            )
            .join(" ")}</p>`
        : "";
    const more = r.has_more
      ? `<a class="older" href="/view/confirmed/${encodeURIComponent(r.label)}?version=${r.version}&cursor=${r.next_cursor}">続きを読む</a>`
      : "";
    const note = r.note ? `<p class="note">${escapeHtml(r.note)}</p>` : "";
    const main = `<h1>確定版 ${escapeHtml(r.label)}（第${r.version}版）</h1>
<p class="range"><time datetime="${r.range.from}">${r.range.from}</time> 〜 <time datetime="${r.range.to}">${r.range.to}</time> ・ ${r.message_count} 件 ・ 登録 ${escapeHtml(r.registered_by)}</p>
${versions}${note}<section id="flow" class="flow">${r.messages.map((m) => renderMessage(m, names)).join("\n")}</section>${more}`;
    return html(page(`確定版 ${r.label} — お通り`, main));
  } catch (e) {
    if (e instanceof OtooriError) return html(page("見つかりません — お通り", `<p class="empty">${escapeHtml(e.message)}</p>`), e.status);
    throw e;
  }
}

async function blobPage(env: Env, id: string) {
  const blob = await getBlobBytes(env, id);
  if (!blob) return html(page("見つかりません — お通り", `<p class="empty">そのブロブはありません。</p>`), 404);
  const raw = `/view/blob/${blob.id}/raw`;
  let content: string;
  if (isImageType(blob.content_type)) {
    content = `<img class="full" src="${raw}" alt="${escapeHtml(blob.id)}">`;
  } else {
    const text = new TextDecoder().decode(blob.data);
    content =
      blob.content_type === "text/markdown"
        ? `<div class="md doc">${renderMarkdown(text)}</div>`
        : `<pre class="doc">${escapeHtml(blob.content_type === "application/json" ? prettyJson(text) : text)}</pre>`;
  }
  const main = `<p class="blobmeta">${escapeHtml(blob.id)} ・ ${escapeHtml(blob.content_type)} ・ ${blob.bytes.toLocaleString("ja-JP")} バイト ・ <a href="${raw}">元のデータ</a></p>${content}`;
  return html(page(`${blob.id} — お通り`, main));
}

function prettyJson(text: string) {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
}

async function blobRaw(env: Env, id: string) {
  const blob = await getBlobBytes(env, id);
  if (!blob) return new Response("Not Found", { status: 404 });
  const type = isImageType(blob.content_type) ? blob.content_type : `${blob.content_type}; charset=utf-8`;
  return new Response(blob.data, {
    headers: {
      "Content-Type": type,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Cache-Control": "private, max-age=86400, immutable",
    },
  });
}

// ---------------------------------------------------------------- 振り分け

export async function handleView(request: Request, env: Env, url: URL): Promise<Response> {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: "GET" } });
  }
  const gate = await checkViewAccess(request, env);
  if (!gate.ok) {
    return new Response(gate.message, { status: gate.status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  const path = url.pathname.replace(/\/+$/, "") || "/view";

  if (path === "/view") return flowPage(env, url);
  if (path === "/view/head") {
    return new Response(JSON.stringify({ head_seq: await getHead(env) }), {
      headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  }
  if (path === "/view/fragment") return fragment(env, url);
  if (path === "/view/confirmed") return confirmedListPage(env);
  if (path === "/view/assets/app.css") {
    return new Response(VIEW_CSS, { headers: { "Content-Type": "text/css; charset=utf-8", "Cache-Control": "no-cache" } });
  }
  if (path === "/view/assets/app.js") {
    return new Response(VIEW_JS, {
      headers: { "Content-Type": "text/javascript; charset=utf-8", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff" },
    });
  }
  let m = /^\/view\/confirmed\/([^/]+)$/.exec(path);
  if (m) return confirmedPage(env, decodeURIComponent(m[1]), url);
  m = /^\/view\/blob\/([^/]+)\/raw$/.exec(path);
  if (m) return blobRaw(env, decodeURIComponent(m[1]));
  m = /^\/view\/blob\/([^/]+)$/.exec(path);
  if (m) return blobPage(env, decodeURIComponent(m[1]));
  return html(page("見つかりません — お通り", `<p class="empty">そのページはありません。</p>`), 404);
}
