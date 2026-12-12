// 著者が眺める読み取り専用ページ（仕様書 7 章）。
// サーバーが HTML を組み立てて返し、小さな JavaScript を 1 つ足す。投稿フォームは置かない。
import MarkdownIt from "markdown-it";
import { checkViewAccess } from "./access";
import { isImageType } from "./blobs";
import type { Env } from "./env";
import { OtooriError } from "./errors";
import {
  blobsForMessages,
  getBlobBytes,
  getHead,
  listConfirmed,
  readConfirmed,
  TIME_EXPR,
  type BlobRef,
  type ConfirmedReadResult,
  type MessageOut,
  type MessageRow,
} from "./store";
import { escapeHtml } from "./util";
import { VIEW_CSS, VIEW_JS } from "./view-assets";
import { isClientId, parsePositionReport, pendingGoto, savePosition } from "./viewpos";

const PAGE_SIZE = 50;
/** 投稿の位置で開く時（?around=N）に、その投稿の前後に出す件数 */
const AROUND_HALF = 25;
/**
 * 流れの最後の投稿の後ろに置く余白の帯。スクロールする中身の一部なので、下にまだ投稿があるうちは
 * 投稿が画面の下端まで流れ、一番下まで来たときだけ空きが出る。最新へ戻る丸ボタンはこの帯の高さに収まる
 */
const END_SPACE = `<div class="end-space" aria-hidden="true"></div>`;
/**
 * 流れが最新まで届いているページの余白の帯。帯の上の方に、細い横線と「ここまでが最新・20:05」の一行を置き、
 * これより下に投稿がないことを示す。時刻（最後の投稿の時刻）はページの JavaScript が入れ、投稿がない間は出さない
 */
const END_SPACE_LATEST = `<div class="end-space"><div class="end-mark" hidden><span class="end-line" aria-hidden="true"></span><p class="end-text">ここまでが最新<span class="end-sep" aria-hidden="true">・</span><time class="end-time"></time></p></div></div>`;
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

type Mode = "single" | "columns";
/** 流れのページの種類。latest：最新の流れ / around：投稿の位置で開いた / at：さかのぼり（それより前を読む） */
type PageKind = "latest" | "around" | "at";

function page(
  title: string,
  main: string,
  opts: { live?: boolean; lastSeq?: number; mode?: Mode; at?: number | null; kind?: PageKind } = {},
) {
  let attrs = opts.live ? ` data-live="1" data-last-seq="${opts.lastSeq ?? 0}"` : "";
  if (opts.kind) attrs += ` data-page="${opts.kind}"`;
  if (opts.mode) attrs += ` data-mode="${opts.mode}"${opts.mode === "columns" ? ' class="wide"' : ""}`;
  // 表示の切り替えは流れのページだけ。ヘッダーの右端に置き、スクロールしても見える
  const modes = opts.mode ? modeSwitch(opts.mode, opts.at ?? null, opts.kind) : "";
  return `<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title><link rel="stylesheet" href="/view/assets/app.css"></head>
<body${attrs}>
<header class="top"><a class="brand" href="/view">お通り</a><nav><a href="/view">流れ</a><a href="/view/confirmed">確定版</a></nav>${modes}</header>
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
      // クリックすると右ペイン（スマホ幅では下からの全面）に開く。JavaScript がなければブロブのページへ移る
      if (isImageType(b.content_type)) {
        return `<li><a class="blob image" href="${href}" title="${label}"><img src="${href}/raw" alt="${label}" loading="lazy"><span>${label}</span></a></li>`;
      }
      return `<li><a class="blob doc" href="${href}" title="${label}"><span class="icon" aria-hidden="true">📄</span><span>${label}</span></a></li>`;
    })
    .join("");
  return `<ul class="blobs">${items}</ul>`;
}

/** 届いた時刻が話した時刻からこれ以上離れていたら、届いた時刻も添える */
const LATE_NOTE_MS = 5 * 60_000;

/** 列に分けるモードで使う、その発言の会話の名前。venue がない古い投稿は投稿したエージェントの名前 */
export function venueLabel(m: { venue?: string; posted_by: string }, names: Map<string, string>) {
  return m.venue ?? names.get(m.posted_by) ?? m.posted_by;
}

/** 投稿へのリンク（その投稿の前後を出し、目印を付けて開く） */
export function permalink(seq: number, mode: Mode = "single") {
  return `/view?around=${seq}${mode === "columns" ? "&amp;mode=columns" : ""}#m${seq}`;
}

export function renderMessage(m: MessageOut, names: Map<string, string>, mode: Mode = "single", focus = false) {
  const heading = m.heading ? `<div class="heading">${escapeHtml(m.heading)}</div>` : "";
  // 表示と並びの基準は話した時刻（なければ届いた時刻）
  const t = m.occurred_at ?? m.received_at;
  const time = `<time class="t-main" datetime="${escapeHtml(t)}" title="${m.occurred_at ? "話した時刻" : "届いた時刻"}">${escapeHtml(t)}</time>`;
  const late =
    m.occurred_at && Math.abs(Date.parse(m.received_at) - Date.parse(m.occurred_at)) >= LATE_NOTE_MS
      ? ` <span class="occurred" title="届いた時刻">（届いた <time datetime="${escapeHtml(m.received_at)}">${escapeHtml(m.received_at)}</time>）</span>`
      : "";
  const venue = venueLabel(m, names);
  const venueTag = m.venue ? ` <span class="venue">${escapeHtml(m.venue)}</span>` : "";
  const redactions = m.redactions ? ` <span class="redactions">差し替え ${m.redactions} か所</span>` : "";
  // 見た目はチャットの吹き出し：話者名と時刻を上に置き、見出しラベル・本文・添付を吹き出しに入れる
  return `<article class="msg speaker-${escapeHtml(m.speaker)}${focus ? " focus" : ""}" id="m${m.seq}" data-seq="${m.seq}" data-t="${escapeHtml(t)}" data-venue="${escapeHtml(venue)}" data-posted-by="${escapeHtml(m.posted_by)}">
<div class="meta"><span class="who">${speakerLabel(m, names)}</span>${venueTag} ${time}${late}${redactions} <a class="seq" href="${permalink(m.seq, mode)}" title="この投稿の位置で開くリンク">#${m.seq}</a></div>
<div class="bubble">${heading}<div class="body md">${renderMarkdown(m.body ?? "")}</div>
${blobIcons(m.blobs)}</div>
</article>`;
}

async function agentNames(env: Env): Promise<Map<string, string>> {
  const { results } = await env.DB.prepare("SELECT id, display_name FROM agents").all<{ id: string; display_name: string }>();
  return new Map(results.map((r) => [r.id, r.display_name]));
}

function rowToOut(r: MessageRow, blobs: Map<number, BlobRef[]>): MessageOut {
  const out: MessageOut = {
    seq: r.seq,
    posted_by: r.posted_by,
    received_at: r.received_at,
    speaker: r.speaker,
    body: r.body,
    blobs: blobs.get(r.seq) ?? [],
  };
  if (r.occurred_at) out.occurred_at = r.occurred_at;
  if (r.venue) out.venue = r.venue;
  if (r.heading) out.heading = r.heading;
  return out;
}

const RAW_COLS = `m.seq, m.posted_by, m.received_at, m.occurred_at, m.venue, m.speaker, m.heading, m.body, ${TIME_EXPR} AS t`;

/**
 * 話した時刻（なければ届いた時刻）、同じなら seq の順で読む。遅れて届いた投稿は、時刻の位置に入る。
 * order が DESC の時は新しい方から limit 件を取り、古い順に並べ直して返す
 */
async function loadByTime(env: Env, where: string, params: unknown[], order: "ASC" | "DESC", limit: number): Promise<MessageOut[]> {
  const { results } = await env.DB.prepare(
    `SELECT ${RAW_COLS} FROM messages m ${where} ORDER BY t ${order}, m.seq ${order} LIMIT ?`,
  )
    .bind(...params, limit)
    .all<MessageRow & { t: string }>();
  const rows = order === "DESC" ? results.reverse() : results;
  const blobs = await blobsForMessages(
    env,
    rows.map((r) => r.seq),
  );
  return rows.map((r) => rowToOut(r, blobs));
}

/** 届いた順（seq）で読む。自動更新の断片用 */
async function loadBySeq(env: Env, since: number, limit: number): Promise<MessageOut[]> {
  const { results } = await env.DB.prepare(`SELECT ${RAW_COLS} FROM messages m WHERE m.seq > ? ORDER BY m.seq LIMIT ?`)
    .bind(since, limit)
    .all<MessageRow>();
  const blobs = await blobsForMessages(
    env,
    results.map((r) => r.seq),
  );
  return results.map((r) => rowToOut(r, blobs));
}

const timeOf = (m: MessageOut) => m.occurred_at ?? m.received_at;
const byTime = (a: MessageOut, b: MessageOut) => (timeOf(a) < timeOf(b) ? -1 : timeOf(a) > timeOf(b) ? 1 : a.seq - b.seq);

// ---------------------------------------------------------------- 画面

function modeOf(url: URL): Mode {
  return url.searchParams.get("mode") === "columns" ? "columns" : "single";
}

// 表示の切り替え。リンクのままでも動き、JavaScript があれば読み込み直さずにその場で切り替える
const MODE_ICONS: Record<Mode, string> = {
  single: `<rect x="6" y="1.5" width="4" height="13" rx="1.2" fill="currentColor"/>`,
  columns: `<rect x="1" y="1.5" width="3.6" height="13" rx="1.2" fill="currentColor"/><rect x="6.2" y="1.5" width="3.6" height="13" rx="1.2" fill="currentColor"/><rect x="11.4" y="1.5" width="3.6" height="13" rx="1.2" fill="currentColor"/>`,
};

function modeSwitch(mode: Mode, at: number | null, kind: PageKind = "at") {
  const atParam = at ? `${kind === "around" ? "around" : "at"}=${at}&amp;` : "";
  const link = (m: Mode, label: string, short: string) =>
    `<a href="/view?${atParam}mode=${m}${at ? `#m${at}` : ""}" data-mode="${m}"${
      m === mode ? ' aria-current="page"' : ""
    } title="${label}" aria-label="${label}"><svg class="mode-icon" viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">${
      MODE_ICONS[m]
    }</svg><span class="label-full" aria-hidden="true">${label}</span><span class="label-short" aria-hidden="true">${short}</span></a>`;
  return `<nav class="modes" aria-label="表示">${link("single", "一本の流れ", "一本")}${link("columns", "会話ごとの列", "列")}</nav>`;
}

async function anchorOf(env: Env, url: URL): Promise<{ seq: number; t: string } | null> {
  const at = url.searchParams.get("at");
  const before = url.searchParams.get("before");
  let row: { seq: number; t: string } | null = null;
  if (at && /^\d{1,15}$/.test(at)) {
    row = await env.DB.prepare(`SELECT m.seq, ${TIME_EXPR} AS t FROM messages m WHERE m.seq = ?`).bind(Number(at)).first();
  } else if (before && /^\d{1,15}$/.test(before)) {
    // 前の版のリンク（?before=N は「seq が N より前」）。N の直前の投稿を基準にする
    row = await env.DB.prepare(
      `SELECT m.seq, ${TIME_EXPR} AS t FROM messages m WHERE m.seq = (SELECT max(seq) FROM messages WHERE seq < ?)`,
    )
      .bind(Number(before))
      .first();
  }
  return row ?? null;
}

/** 一番上の投稿より前があれば「それより前を読む」のリンク */
async function olderLink(env: Env, first: MessageOut | undefined, mode: Mode) {
  if (!first) return "";
  const prev = await env.DB.prepare(
    `SELECT m.seq FROM messages m WHERE ${TIME_EXPR} < ? OR (${TIME_EXPR} = ? AND m.seq < ?) ORDER BY ${TIME_EXPR} DESC, m.seq DESC LIMIT 1`,
  )
    .bind(timeOf(first), timeOf(first), first.seq)
    .first<{ seq: number }>();
  const modeParam = mode === "columns" ? "&amp;mode=columns" : "";
  return prev ? `<a class="older" href="/view?at=${prev.seq}${modeParam}#m${prev.seq}">それより前を読む</a>` : "";
}

/** atLatest：流れの後ろが最新まで届いている（最新の流れ、最新まで届いた ?around=N）。余白の帯に目印を置く */
function flowMain(older: string, list: string, mode: Mode, after: string, atLatest = false) {
  const venues = mode === "columns" ? `<div id="venues" class="venue-head" aria-hidden="true"></div>` : "";
  return `${older}${venues}<section id="flow" class="flow${mode === "columns" ? " columns" : ""}">${list}</section>${after}${
    atLatest ? END_SPACE_LATEST : END_SPACE
  }`;
}

const latestLink = (mode: Mode) => `<a class="newer" href="/view${mode === "columns" ? "?mode=columns" : ""}">最新の流れへ</a>`;

async function flowPage(env: Env, url: URL) {
  const mode = modeOf(url);
  const around = url.searchParams.get("around");
  if (around !== null) return aroundPage(env, mode, around);
  const anchored = url.searchParams.has("at") || url.searchParams.has("before");
  const anchor = anchored ? await anchorOf(env, url) : null;
  const names = await agentNames(env);
  const head = await getHead(env);
  // 基準の投稿（それ自身を含む）から、時刻をさかのぼって PAGE_SIZE 件
  const msgs = anchor
    ? await loadByTime(env, `WHERE ${TIME_EXPR} < ? OR (${TIME_EXPR} = ? AND m.seq <= ?)`, [anchor.t, anchor.t, anchor.seq], "DESC", PAGE_SIZE)
    : anchored
      ? []
      : await loadByTime(env, "", [], "DESC", PAGE_SIZE);
  const older = await olderLink(env, msgs[0], mode);
  const newer = anchored ? latestLink(mode) : "";
  const empty = msgs.length ? "" : `<p class="empty">${anchored ? "その投稿は見つかりません。" : "まだ書き込みはありません。"}</p>`;
  const list = msgs.map((m) => renderMessage(m, names, mode)).join("\n");
  const live = !anchored;
  return html(
    page("お通り", flowMain(older, list, mode, `${empty}${newer}`, live), {
      live,
      lastSeq: live ? head : 0,
      mode,
      at: anchor?.seq ?? null,
      kind: anchored ? "at" : "latest",
    }),
  );
}

/**
 * 投稿の位置で開くページ（?around=N）。その投稿の前後を AROUND_HALF 件ずつ出し、その投稿に目印を付ける。
 * 後ろが最新まで届いていれば、最新の流れと同じく新着を自動で足す
 */
async function aroundPage(env: Env, mode: Mode, raw: string) {
  const names = await agentNames(env);
  const head = await getHead(env);
  const row = /^\d{1,15}$/.test(raw)
    ? await env.DB.prepare(`SELECT m.seq, ${TIME_EXPR} AS t FROM messages m WHERE m.seq = ?`)
        .bind(Number(raw))
        .first<{ seq: number; t: string }>()
    : null;
  if (!row) {
    const main = flowMain("", "", mode, `<p class="empty">その投稿は見つかりません。</p>${latestLink(mode)}`);
    return html(page("お通り", main, { mode, kind: "around" }), 404);
  }
  const before = await loadByTime(
    env,
    `WHERE ${TIME_EXPR} < ? OR (${TIME_EXPR} = ? AND m.seq <= ?)`,
    [row.t, row.t, row.seq],
    "DESC",
    AROUND_HALF + 1,
  );
  const afterAll = await loadByTime(
    env,
    `WHERE ${TIME_EXPR} > ? OR (${TIME_EXPR} = ? AND m.seq > ?)`,
    [row.t, row.t, row.seq],
    "ASC",
    AROUND_HALF + 1,
  );
  const hasMore = afterAll.length > AROUND_HALF;
  const msgs = [...before, ...(hasMore ? afterAll.slice(0, AROUND_HALF) : afterAll)];
  const older = await olderLink(env, msgs[0], mode);
  const last = msgs[msgs.length - 1];
  const newer = hasMore
    ? `<p class="more-links"><a class="newer" href="${permalink(last.seq, mode)}">それより後を読む</a> ${latestLink(mode)}</p>`
    : "";
  const list = msgs.map((m) => renderMessage(m, names, mode, m.seq === row.seq)).join("\n");
  const live = !hasMore;
  return html(
    page(`#${row.seq} — お通り`, flowMain(older, list, mode, newer, live), {
      live,
      lastSeq: live ? head : 0,
      mode,
      at: row.seq,
      kind: "around",
    }),
  );
}

async function fragment(env: Env, url: URL) {
  const since = url.searchParams.get("since") ?? "";
  if (!/^\d{1,15}$/.test(since)) return html("", 400);
  const mode = modeOf(url);
  const names = await agentNames(env);
  // 届いた順（seq）で取り、置き場所（時刻の順）はページの JavaScript が決める
  const msgs = await loadBySeq(env, Number(since), FRAGMENT_MAX);
  const last = msgs.length ? msgs[msgs.length - 1].seq : Number(since);
  return html(msgs.map((m) => renderMessage(m, names, mode)).join("\n"), 200, {
    "X-Otoori-Last-Seq": String(last),
    "X-Otoori-Has-More": msgs.length === FRAGMENT_MAX ? "1" : "0",
  });
}

async function confirmedListPage(env: Env) {
  const { confirmed } = await listConfirmed(env, 500);
  const rows = confirmed
    .map((c) => {
      const late = c.late_count ? ` <span class="late" title="確定後に届いた、この範囲の投稿">後から ${c.late_count} 件</span>` : "";
      const summary = c.summary ? `<tr class="summary-row"><td colspan="6"><div class="md summary">${renderMarkdown(c.summary)}</div></td></tr>` : "";
      return `<tr><td><a href="/view/confirmed/${encodeURIComponent(c.label)}?version=${c.version}">${escapeHtml(c.label)}</a></td>
<td>第${c.version}版</td><td><time datetime="${c.range.from}">${c.range.from}</time> 〜 <time datetime="${c.range.to}">${c.range.to}</time></td>
<td>${c.message_count} 件${late}</td><td>${escapeHtml(c.registered_by)}</td><td><time datetime="${c.registered_at}">${c.registered_at}</time></td></tr>${summary}`;
    })
    .join("");
  const main = confirmed.length
    ? `<h1>確定版</h1><table class="confirmed"><thead><tr><th>ラベル</th><th>版</th><th>範囲</th><th>件数</th><th>登録者</th><th>登録時刻</th></tr></thead><tbody>${rows}</tbody></table>`
    : `<h1>確定版</h1><p class="empty">確定版はまだありません。Muse が一日分の会話を確定すると、ここに日ごとに並びます。</p>`;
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
    const summary = r.summary ? `<section class="md summary"><h2>その日の要点</h2>${renderMarkdown(r.summary)}</section>` : "";
    const memory = r.global_memory
      ? `<details class="global-memory"><summary>この時点の全体メモリ</summary><div class="md doc">${renderMarkdown(r.global_memory)}</div></details>`
      : "";
    const late = r.late_count ? `<p class="late">確定後に、この範囲の投稿が ${r.late_count} 件届いています（流れのページで読めます）。</p>` : "";
    const main = `<h1>確定版 ${escapeHtml(r.label)}（第${r.version}版）</h1>
<p class="range"><time datetime="${r.range.from}">${r.range.from}</time> 〜 <time datetime="${r.range.to}">${r.range.to}</time> ・ ${r.message_count} 件 ・ 登録 ${escapeHtml(r.registered_by)}</p>
${versions}${note}${late}${summary}${memory}<section id="flow" class="flow">${[...r.messages].sort(byTime).map((m) => renderMessage(m, names)).join("\n")}</section>${more}${END_SPACE}`;
    return html(page(`確定版 ${r.label} — お通り`, main));
  } catch (e) {
    if (e instanceof OtooriError) return html(page("見つかりません — お通り", `<p class="empty">${escapeHtml(e.message)}</p>`), e.status);
    throw e;
  }
}

type BlobBytes = NonNullable<Awaited<ReturnType<typeof getBlobBytes>>>;

/** ブロブの中身の HTML。ブロブのページと右ペインで同じものを使う */
function blobContent(blob: BlobBytes) {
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
  const meta = `<p class="blobmeta">${escapeHtml(blob.id)} ・ ${escapeHtml(blob.content_type)} ・ ${blob.bytes.toLocaleString("ja-JP")} バイト ・ <a href="${raw}" target="_blank" rel="noopener">元のデータ</a></p>`;
  return { meta, content };
}

async function blobPage(env: Env, id: string) {
  const blob = await getBlobBytes(env, id);
  if (!blob) return html(page("見つかりません — お通り", `<p class="empty">そのブロブはありません。</p>`), 404);
  const { meta, content } = blobContent(blob);
  return html(page(`${blob.id} — お通り`, `${meta}${content}`));
}

/** 右ペインに入れる断片。ページの枠は付けない */
async function blobPanel(env: Env, id: string) {
  const blob = await getBlobBytes(env, id);
  if (!blob) return html(`<p class="empty">そのブロブはありません。</p>`, 404);
  const { meta, content } = blobContent(blob);
  return html(`${content}${meta}`);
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

/** POST /view/position：閲覧ページが、画面に出ている投稿の範囲を伝える（仕様書 7.5 節） */
async function position(request: Request, env: Env, url: URL) {
  // よそのサイトからの書き込みを受けない。JSON の本文は、よそのページからは事前確認なしに送れない
  const origin = request.headers.get("Origin");
  const site = request.headers.get("Sec-Fetch-Site");
  if ((origin && origin !== url.origin) || (site && site !== "same-origin")) {
    return new Response("Forbidden", { status: 403 });
  }
  if (!(request.headers.get("Content-Type") ?? "").toLowerCase().startsWith("application/json")) {
    return new Response("Unsupported Media Type", { status: 415 });
  }
  const text = await request.text();
  if (text.length > 8_192) return new Response("Payload Too Large", { status: 413 });
  let report;
  try {
    report = parsePositionReport(JSON.parse(text));
  } catch (e) {
    if (e instanceof SyntaxError || e instanceof OtooriError) return new Response("Bad Request", { status: 400 });
    throw e;
  }
  await savePosition(env, report);
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}

/** GET /view/head：最新の seq。client を渡すと、その画面へのエージェントからの指示（画面を動かす）も返す */
async function headJson(env: Env, url: URL) {
  const client = url.searchParams.get("client");
  const [head, go] = await Promise.all([getHead(env), isClientId(client) ? pendingGoto(env, client) : Promise.resolve(null)]);
  return new Response(JSON.stringify(go ? { head_seq: head, goto: go } : { head_seq: head }), {
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

export async function handleView(request: Request, env: Env, url: URL): Promise<Response> {
  const path = url.pathname.replace(/\/+$/, "") || "/view";
  const isPosition = path === "/view/position";
  if (isPosition ? request.method !== "POST" : request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method Not Allowed", { status: 405, headers: { Allow: isPosition ? "POST" : "GET" } });
  }
  const gate = await checkViewAccess(request, env);
  if (!gate.ok) {
    return new Response(gate.message, { status: gate.status, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }

  if (isPosition) return position(request, env, url);
  if (path === "/view") return flowPage(env, url);
  if (path === "/view/head") return headJson(env, url);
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
  m = /^\/view\/blob\/([^/]+)\/panel$/.exec(path);
  if (m) return blobPanel(env, decodeURIComponent(m[1]));
  m = /^\/view\/blob\/([^/]+)\/raw$/.exec(path);
  if (m) return blobRaw(env, decodeURIComponent(m[1]));
  m = /^\/view\/blob\/([^/]+)$/.exec(path);
  if (m) return blobPage(env, decodeURIComponent(m[1]));
  return html(page("見つかりません — お通り", `<p class="empty">そのページはありません。</p>`), 404);
}
