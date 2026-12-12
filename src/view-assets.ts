// 閲覧ページの CSS と JavaScript。Worker から配る（別のビルド手順を持ち込まないため）。

export const VIEW_CSS = `
/* チャットの吹き出し。著者は右寄せの淡い色、エージェントは左寄せの薄いグレー。装飾は増やさない */
:root {
  --fg: #1d1d1f; --muted: #6e6e73; --line: #e5e5ea; --bg: #ffffff; --card: #ffffff;
  --accent: #2f5fb3; --label-bg: rgba(0, 0, 0, .06); --code-bg: rgba(0, 0, 0, .05);
  --bubble-agent: #f2f2f4; --bubble-human: #f3d3e0; --bubble-other-line: #d9d9de;
  /* 長い本文は表示上 16 行で畳む（著者の案。お通りの実データで縮む割合を確かめた） */
  --collapsed-lines: 16; --lh: 1.75;
  --collapsed-height: calc(var(--collapsed-lines) * var(--lh) * 1em);
  /* 最後の投稿の後ろの余白（チャットアプリの入力欄くらい）と、そこに収まる丸ボタンの大きさ */
  --end-space: 6.5rem; --latest-size: 3rem;
  /* 右ペインの幅。左の会話には少なくとも 22rem ほど残る */
  --pane-w: min(56rem, 50vw);
}
@media (prefers-color-scheme: dark) {
  :root { --fg: #f2f2f7; --muted: #a1a1a6; --line: #38383a; --bg: #161617; --card: #1f1f21;
          --accent: #8ab4f8; --label-bg: rgba(255, 255, 255, .09); --code-bg: rgba(255, 255, 255, .07);
          --bubble-agent: #262628; --bubble-human: #4a2e3b; --bubble-other-line: #48484c; }
}
* { box-sizing: border-box; }
html { -webkit-text-size-adjust: 100%; text-size-adjust: 100%; }
/* 本文は 16px、行の高さは和文に合わせて広めにとる。行頭に小書きの仮名や句読点が来ないように line-break: strict */
body { margin: 0; background: var(--bg); color: var(--fg);
  font: 16px/var(--lh) system-ui, -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Hiragino Kaku Gothic ProN",
    "Noto Sans JP", "Yu Gothic UI", Meiryo, sans-serif;
  line-break: strict; -webkit-font-smoothing: antialiased; }
a { color: var(--accent); }
code, pre, kbd, samp { font-family: ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace; }
header.top { position: sticky; top: 0; z-index: 2; display: flex; gap: 1.5em; align-items: center;
  padding: .45em 1em; background: var(--bg); border-bottom: 1px solid var(--line); font-size: .94em; }
header.top .brand { font-weight: 700; text-decoration: none; color: var(--fg); }
header.top nav a { margin-right: 1em; color: var(--muted); text-decoration: none; }
header.top nav a:hover { color: var(--fg); }
/* 吹き出しの最大幅（86%）で 1 行がおよそ 40 字になる幅 */
main { max-width: 46em; margin: 0 auto; padding: 1em; }
h1 { font-size: 1.2em; }

.flow { display: flex; flex-direction: column; gap: 1.1em; }
.day { margin: 1em 0 0; text-align: center; color: var(--muted); font-size: .8em;
  display: flex; align-items: center; gap: .75em; }
.day::before, .day::after { content: ""; flex: 1; border-top: 1px solid var(--line); }

/* 1 件の発言：上に話者名と時刻、下に吹き出し */
.msg { display: flex; flex-direction: column; align-items: flex-start; max-width: 86%; min-width: 0; }
.msg.speaker-human { align-self: flex-end; align-items: flex-end; }
.meta { font-size: .78em; color: var(--muted); margin: 0 .9rem .25em; line-height: 1.5; }
.meta .who { font-weight: 600; color: var(--fg); }
/* 話者の記号。形は view.ts、色はここで決める */
.sym { display: inline-block; width: 1.4em; height: 1.4em; margin-right: .35em; vertical-align: -.35em; }
.sym-author { color: #c2577f; }
.sym-muse { color: #7a5bc7; }
.sym-duet-macstudio { color: #3f74c4; }
.sym-agent, .sym-other { color: var(--muted); }
@media (prefers-color-scheme: dark) {
  .sym-author { color: #d77a9c; }
  .sym-muse { color: #9a82dc; }
  .sym-duet-macstudio { color: #6b98dc; }
}
.meta .via, .meta .occurred, .meta .redactions { font-weight: 400; color: var(--muted); }
.meta .seq { color: var(--muted); text-decoration: none; margin-left: .3em; }
.meta .seq:hover { text-decoration: underline; }
.speaker-human .meta { text-align: right; }

.bubble { max-width: 100%; min-width: 0; padding: .6em 1.1em; border-radius: 18px;
  background: var(--bubble-agent); }
.speaker-human .bubble { background: var(--bubble-human); }
.speaker-other .bubble { background: transparent; border: 1px solid var(--bubble-other-line); }
.msg.is-new .bubble { animation: arrive 1.2s ease-out; }
@keyframes arrive { from { box-shadow: 0 0 0 3px var(--accent); } to { box-shadow: 0 0 0 0 transparent; } }
@media (prefers-reduced-motion: reduce) { .msg.is-new .bubble { animation: none; } }

.heading { display: inline-block; font-size: .75em; font-weight: 600; color: var(--muted);
  background: var(--label-bg); border-radius: 6px; padding: 0 .55em; margin: .15em 0 .1em; }
.body { position: relative; overflow-wrap: anywhere; }
.body > :first-child { margin-top: .15em; }
.body > :last-child { margin-bottom: .15em; }
.md p { margin: .6em 0; }
.md li + li { margin-top: .2em; }
/* 本文の中の見出しは、吹き出しの中で大きくなりすぎないようにする */
.body h1, .body h2, .body h3, .body h4, .body h5, .body h6 { font-size: 1em; line-height: 1.5; margin: 1em 0 .35em; }
.body h1, .body h2 { font-size: 1.08em; }
.md.doc h1 { font-size: 1.35em; line-height: 1.4; }
.md.doc h2 { font-size: 1.15em; line-height: 1.45; margin-top: 1.6em; }
.md.doc h3 { font-size: 1.02em; margin-top: 1.4em; }
.md hr { border: 0; border-top: 1px solid var(--line); margin: 1.2em 0; }
/* 畳んだ本文：一番下の 1〜2 行分だけを、にじませながら薄くする */
.body.collapsed { --fade: 3.2em; max-height: var(--collapsed-height); overflow: hidden; cursor: pointer;
  -webkit-mask-image: linear-gradient(to bottom, #000 calc(100% - var(--fade)), transparent);
          mask-image: linear-gradient(to bottom, #000 calc(100% - var(--fade)), transparent); }
.body.collapsed::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: var(--fade);
  -webkit-backdrop-filter: blur(2px); backdrop-filter: blur(2px); pointer-events: none; }
.toggle { display: block; border: 0; background: none; color: var(--muted); padding: .1em 0 .2em; font: inherit; font-size: .82em; cursor: pointer; }
.toggle:hover { color: var(--fg); }
.md img { max-width: 240px; max-height: 180px; border-radius: 8px; vertical-align: middle; }
.md img[src^="/view/blob/"] { cursor: zoom-in; }
.md pre, pre.doc { overflow-x: auto; background: var(--code-bg); padding: .6em .8em; border-radius: 8px; font-size: .86em; line-height: 1.55; }
.md code { font-size: .88em; background: var(--code-bg); border-radius: 4px; padding: .05em .3em; }
.md pre code { background: none; padding: 0; font-size: 1em; }
.md blockquote { margin-left: 0; padding-left: 1em; border-left: 3px solid var(--line); color: var(--muted); }
.md ul, .md ol { padding-left: 1.4em; }
.md table { border-collapse: collapse; display: block; overflow-x: auto; font-size: .92em; }
.md th, .md td { border: 1px solid var(--line); padding: .2em .5em; }
.blobs { list-style: none; display: flex; flex-wrap: wrap; gap: .5em; margin: .5em 0 .2em; padding: 0; }
.blob { display: inline-flex; align-items: center; gap: .4em; font-size: .82em; text-decoration: none;
  background: var(--card); border: 1px solid var(--line); border-radius: 10px; padding: .3em .7em .3em .4em; color: var(--fg); max-width: 18em;
  transition: border-color .12s; }
.blob:hover { border-color: var(--muted); }
.blob.active { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
.blob .icon { font-size: 1.4em; line-height: 1; padding-left: .15em; }
.blob span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.blob.image img { width: 40px; height: 40px; object-fit: cover; border-radius: 6px; }

.older, .newer { display: block; text-align: center; margin: .5em 0 1em; }
.more-links { display: flex; justify-content: center; gap: 2em; margin: .5em 0 1em; }
.more-links .newer { display: inline; margin: 0; }
/* 投稿の位置で開いた時・エージェントが画面を動かした時の目印。枠は残し、着いた時だけ光らせる */
.msg.focus .bubble { outline: 2px solid var(--accent); outline-offset: 3px; }
.msg.flash .bubble { animation: arrive 1.6s ease-out; }
@media (prefers-reduced-motion: reduce) { .msg.flash .bubble { animation: none; } }
.empty, .blobmeta, .range, .versions, .note { color: var(--muted); }
.blobmeta { font-size: .85em; }
img.full { max-width: 100%; }
.md.doc { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: .5em 1.2em; }
table.confirmed { border-collapse: collapse; width: 100%; font-size: .9em; }
table.confirmed th, table.confirmed td { border-bottom: 1px solid var(--line); padding: .35em .5em; text-align: left; vertical-align: top; }

/* 最後の投稿の後ろの余白。一番下まで来たときだけ見える */
.end-space { height: calc(var(--end-space) + env(safe-area-inset-bottom, 0px)); }
/* 最新まで届いている流れの、帯の上の方に置く目印。細い横線と「ここまでが最新・20:05」の小さな一行。
   帯の上の方に寄せ、丸ボタン（帯の真ん中の高さ）とは重ならない位置に置く。色は控えめにする */
.end-mark { padding-top: .9rem; display: flex; flex-direction: column; align-items: center; gap: .4rem;
  color: var(--muted); font-size: .75rem; line-height: 1.4; }
.end-mark[hidden] { display: none; }
.end-line { display: block; width: min(10rem, 40%); border-top: 1px solid var(--line); }
.end-text { margin: 0; font-variant-numeric: tabular-nums; letter-spacing: .02em; }

/* 表示モードの切り替え：ヘッダーの右端の、二つに分かれたボタン。今の表示が塗られて見える */
header.top .modes { margin-left: auto; display: inline-flex; flex: none; border: 1px solid var(--line); border-radius: 8px;
  overflow: hidden; font-size: .82em; line-height: 1.4; }
header.top .modes a { display: inline-flex; align-items: center; gap: .35em; margin: 0; padding: .3em .7em;
  color: var(--muted); text-decoration: none; background: var(--bg); }
header.top .modes a + a { border-left: 1px solid var(--line); }
header.top .modes a:hover { color: var(--fg); }
header.top .modes a[aria-current="page"] { background: var(--accent); color: #fff; }
@media (prefers-color-scheme: dark) { header.top .modes a[aria-current="page"] { color: #10151f; } }
.mode-icon { width: 1.05em; height: 1.05em; flex: none; }
.modes .label-short { display: none; }

/* 一番下へ戻る丸ボタン：画面の下の真ん中。一番下にいないときだけ出し、画面の下端より下にある件数を添える。
   件数がないときは丸、あるときは横に伸びる */
.to-latest { position: fixed; z-index: 3; left: 50%;
  bottom: calc((var(--end-space) - var(--latest-size)) / 2 + env(safe-area-inset-bottom, 0px));
  display: inline-flex; align-items: center; justify-content: center; gap: .3em;
  min-width: var(--latest-size); height: var(--latest-size); padding: 0 .9em; border: 1px solid var(--line); border-radius: 999px;
  background: var(--card); color: var(--fg); font: inherit; font-size: .95em; font-weight: 600; font-variant-numeric: tabular-nums;
  cursor: pointer; box-shadow: 0 3px 14px rgba(0, 0, 0, .16), 0 1px 3px rgba(0, 0, 0, .1);
  transform: translateX(-50%); transition: opacity .15s, transform .15s; }
.to-latest:not(.has-count) { padding: 0; }
.to-latest:hover { border-color: var(--muted); }
.to-latest:not(.show) { opacity: 0; transform: translate(-50%, .6em); pointer-events: none; visibility: hidden;
  transition: opacity .15s, transform .15s, visibility 0s .15s; }
.to-latest svg { width: 1.25em; height: 1.25em; flex: none; }
.to-latest:not(.has-count) .count { display: none; }
@media (prefers-color-scheme: dark) { .to-latest { box-shadow: 0 3px 14px rgba(0, 0, 0, .5); } }
@media (prefers-reduced-motion: reduce) { .to-latest, .to-latest:not(.show) { transition: none; } }

/* venue の札、確定後に届いた分の印 */
.meta .venue { font-weight: 400; color: var(--muted); border: 1px solid var(--line); border-radius: 6px; padding: 0 .4em; margin-left: .3em; }
.late { color: #b4572e; font-size: .9em; }
.summary { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: .2em 1em; margin: .6em 0 1em; }
.summary h2 { font-size: 1em; margin: .6em 0 .2em; }
tr.summary-row td { border-bottom: 1px solid var(--line); }
tr.summary-row .summary { margin: 0 0 .4em; font-size: .92em; }
details.global-memory { margin: 0 0 1em; }
details.global-memory summary { cursor: pointer; color: var(--muted); }

/* 会話ごとの列：列の割り当てと行は JavaScript が決める。一件ごとに一行（空いた時間は詰まる） */
body.wide main { max-width: none; }
.venue-head { display: grid; gap: 0 1em; position: sticky; top: var(--header-h, 2.6em); z-index: 1; background: var(--bg);
  border-bottom: 1px solid var(--line); padding: .3em 0; margin-bottom: .5em; font-size: .8em; font-weight: 600; color: var(--muted); }
.venue-head > div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.flow.columns { display: grid; gap: .6em 1em; align-items: start; }
.flow.columns .msg { max-width: 100%; justify-self: start; align-self: start; }
.flow.columns .msg.speaker-human { justify-self: end; }
.flow.columns .meta .venue { display: none; }

/* 右ペイン：画像や文書のカードを押すと、会話はそのまま左に残し、右に本体を開く（Claude のアーティファクトの表示に倣う）。
   列表示では、空いた幅に列が詰まる */
.pane { position: fixed; z-index: 3; top: var(--header-h, 2.6em); right: 0; bottom: 0; width: var(--pane-w);
  display: flex; flex-direction: column; background: var(--bg); border-left: 1px solid var(--line); }
.pane[hidden] { display: none; }
.pane-head { display: flex; align-items: center; gap: .5em; padding: .5em .6em .5em 1.1em; border-bottom: 1px solid var(--line); flex: none; }
.pane-title { flex: 1; min-width: 0; font-weight: 600; font-size: .95em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.pane-head a, .pane-close { flex: none; display: inline-flex; align-items: center; justify-content: center; gap: .3em;
  height: 2.2em; min-width: 2.2em; padding: 0 .6em; border: 1px solid transparent; border-radius: 8px; background: none;
  color: var(--muted); font: inherit; font-size: .85em; text-decoration: none; cursor: pointer; }
.pane-head a:hover, .pane-close:hover { color: var(--fg); border-color: var(--line); }
.pane-close svg { width: 1.1em; height: 1.1em; }
.pane-body { flex: 1; min-height: 0; overflow: auto; overscroll-behavior: contain; padding: 1em 1.2em 3em; }
.pane-body .md.doc { border: 0; padding: 0; background: none; max-width: 42em; }
.pane-body img.full { display: block; margin: 0 auto; max-height: calc(100vh - var(--header-h, 2.6em) - 7em); object-fit: contain; border-radius: 6px; }
.pane-body pre.doc { margin: 0; }
.pane-body .blobmeta { margin-top: 1.5em; }
.pane-body .loading { color: var(--muted); }
body.pane-open { padding-right: var(--pane-w); }
body.pane-open .to-latest { left: calc(50% - var(--pane-w) / 2); }

@media (max-width: 760px) {
  /* スマホ幅：右ペインは下から全面に開くシートにする */
  .pane { z-index: 5; top: max(env(safe-area-inset-top, 0px), .6rem); left: 0; width: auto; border-left: 0;
    border-radius: 14px 14px 0 0; box-shadow: 0 -4px 24px rgba(0, 0, 0, .25); animation: sheet-up .22s ease-out; }
  @keyframes sheet-up { from { transform: translateY(100%); } to { transform: none; } }
  .pane-body { padding-bottom: calc(3em + env(safe-area-inset-bottom, 0px)); }
  .pane-body img.full { max-height: none; }
  body.pane-open { padding-right: 0; }
  body.pane-open .to-latest { left: 50%; }
}
@media (max-width: 760px) and (prefers-reduced-motion: reduce) { .pane { animation: none; } }

@media (max-width: 600px) {
  header.top { gap: .9em; padding: .45em .7em; }
  header.top nav a { margin-right: .7em; }
  .modes .label-full { display: none; }
  .modes .label-short { display: inline; }
  header.top .modes a { padding: .3em .55em; }
  main { padding: .75em .6em; }
  .msg { max-width: 94%; }
  .bubble { padding: .55em .95em; border-radius: 16px; }
  .md img { max-width: 100%; }
  table.confirmed { display: block; overflow-x: auto; }
}
`;

export const VIEW_JS = `(() => {
  "use strict";
  const POLL_MS = 5000;
  const dayFmt = new Intl.DateTimeFormat(undefined, { year: "numeric", month: "long", day: "numeric", weekday: "short" });
  const timeFmt = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
  const fullFmt = new Intl.DateTimeFormat(undefined, { dateStyle: "full", timeStyle: "long" });
  const dayKey = (d) => d.getFullYear() + "-" + d.getMonth() + "-" + d.getDate();

  // 時刻をブラウザのタイムゾーンで出す
  function localizeTimes(root) {
    for (const t of root.querySelectorAll("time[datetime]")) {
      if (t.dataset.done) continue;
      const d = new Date(t.getAttribute("datetime"));
      if (isNaN(d)) continue;
      t.title = (t.title ? t.title + "：" : "") + fullFmt.format(d);
      t.textContent = t.closest(".meta") ? timeFmt.format(d) : dayFmt.format(d) + " " + timeFmt.format(d);
      t.dataset.done = "1";
    }
  }

  // 並びの基準：話した時刻（なければ届いた時刻）、同じなら seq
  function keyOf(msg) {
    return [msg.dataset.t || "", Number(msg.dataset.seq || "0")];
  }
  function before(a, b) {
    const [ta, sa] = keyOf(a), [tb, sb] = keyOf(b);
    return ta < tb || (ta === tb && sa < sb);
  }

  // 日付が変わる所に区切り線を引く。差し込みで順番が変わるので、毎回引き直す
  function addDaySeparators(flow) {
    for (const el of Array.from(flow.querySelectorAll(":scope > .day"))) el.remove();
    let prev = null;
    for (const el of Array.from(flow.children)) {
      if (!el.classList.contains("msg")) continue;
      const d = new Date(el.dataset.t);
      if (isNaN(d)) continue;
      const key = dayKey(d);
      if (key !== prev) {
        const sep = document.createElement("div");
        sep.className = "day";
        sep.dataset.day = key;
        sep.textContent = dayFmt.format(d);
        flow.insertBefore(sep, el);
        prev = key;
      }
    }
  }

  // 遅れて届いた投稿は、時刻の位置に差し込む
  function insertSorted(flow, el) {
    const seq = el.dataset.seq;
    if (seq && document.getElementById("m" + seq)) return false;
    const msgs = flow.querySelectorAll(":scope > .msg");
    for (let i = msgs.length - 1; i >= 0; i--) {
      if (!before(el, msgs[i])) { msgs[i].after(el); return true; }
    }
    flow.prepend(el);
    return true;
  }

  // 会話ごとの列：venue ごとに列を分け、共通の縦の並びに置く。時間の目盛りには合わせず、
  // 一件ごとに一行を使う（何も話していない時間は詰まる）。日付の区切りは全部の列にまたがる
  // 列の並びは固定：Muse の会話が左端、Claude Duet の会話が右端、それ以外はその間に出てきた順
  function venueGroup(venue, postedBy) {
    const v = venue.toLowerCase();
    if (/^muse(\\s|\\/|$)/.test(v)) return 0;
    if (/^(claude\\s+)?duet(\\s|\\/|$)/.test(v)) return 2;
    if (postedBy === "muse") return 0;
    if (/^duet(-|$)/.test(postedBy)) return 2;
    return 1;
  }
  function layoutColumns(flow) {
    if (!flow.classList.contains("columns")) return;
    const venues = [];
    const groups = new Map();
    for (const el of flow.querySelectorAll(":scope > .msg")) {
      const v = el.dataset.venue || "";
      if (!groups.has(v)) { venues.push(v); groups.set(v, venueGroup(v, el.dataset.postedBy || "")); }
    }
    venues.sort((a, b) => groups.get(a) - groups.get(b));
    const tmpl = "repeat(" + Math.max(venues.length, 1) + ", minmax(0, 1fr))";
    flow.style.gridTemplateColumns = tmpl;
    const head = document.getElementById("venues");
    if (head) {
      head.style.gridTemplateColumns = tmpl;
      head.replaceChildren(...venues.map((v) => {
        const d = document.createElement("div");
        d.textContent = v;
        return d;
      }));
    }
    let row = 0;
    for (const el of Array.from(flow.children)) {
      row++;
      el.style.gridRow = String(row);
      el.style.gridColumn = el.classList.contains("msg") ? String(venues.indexOf(el.dataset.venue || "") + 1) : "1 / -1";
    }
  }

  // 長い本文は、下を薄くして畳む。クリックで下に伸びる（画像とリンクのクリックはそれぞれの動きに任せる）
  function setupCollapse(root) {
    for (const body of root.querySelectorAll(".msg .bubble > .body")) {
      if (body.dataset.ready) continue;
      body.dataset.ready = "1";
      body.classList.add("collapsed");
      // 畳んでも隠れるのが 3 行に満たないなら畳まない（17 行の本文を 16 行に縮めても読みやすくならないため）
      const line = parseFloat(getComputedStyle(body).lineHeight) || 28;
      if (body.scrollHeight <= body.clientHeight + line * 3) { body.classList.remove("collapsed"); continue; }
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "toggle";
      btn.textContent = "続きを読む";
      const toggle = () => {
        const open = body.classList.toggle("collapsed") === false;
        btn.textContent = open ? "畳む" : "続きを読む";
      };
      btn.addEventListener("click", toggle);
      body.addEventListener("click", (e) => {
        if (body.classList.contains("collapsed") && !e.target.closest("a, img")) toggle();
      });
      body.after(btn);
    }
  }

  function prepare(root) {
    localizeTimes(root);
    setupCollapse(root);
  }

  function relayout(flow) {
    addDaySeparators(flow);
    layoutColumns(flow);
  }

  const flow = document.getElementById("flow");
  const body = document.body;
  const header = document.querySelector("header.top");
  const scroller = document.scrollingElement || document.documentElement;
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const isFlowPage = !!flow && !!body.dataset.mode;
  const live = body.dataset.live === "1";
  const pageKind = body.dataset.page || "latest";
  const currentMode = () => (body.dataset.mode === "columns" ? "columns" : "single");

  // 列の見出しと右ペインをヘッダーのすぐ下に置くため、ヘッダーの高さを CSS に渡す（スマホ幅では折り返して高くなる）
  function syncHeaderHeight() {
    if (header) document.documentElement.style.setProperty("--header-h", header.offsetHeight + "px");
  }
  syncHeaderHeight();

  prepare(document);
  if (flow) relayout(flow);
  // 読んでいる位置はこの下の仕組みで保つので、ブラウザの位置合わせ（scroll anchoring）と二重に動かないように止める
  if (flow) document.documentElement.style.overflowAnchor = "none";

  // ---- 読んでいる位置の保持と、最新への追従
  // ・上を読んでいる間：一番上に見えている投稿を目印にし、新着・画像の読み込み・幅の変化で中身の高さが変わっても、
  //   その投稿の画面上の位置を元に戻す（下に投稿が増えても、上に遅れて届いた投稿が入っても、読んでいる所は動かない）
  // ・最新（一番下）を見ている間：中身が増えたら一番下へ流れ、最新の投稿が一番下に出る
  // スクロールそのものはブラウザと OS に任せ、ページ側で加速や慣性を足すことはしない
  const msgList = () => (flow ? flow.querySelectorAll(":scope > .msg") : []);
  function viewTop() {
    let top = header ? header.getBoundingClientRect().bottom : 0;
    const head = document.getElementById("venues");
    if (head) top = Math.max(top, head.getBoundingClientRect().bottom);
    return top;
  }
  // 投稿は上から順に並んでいる（列表示でも一件ごとに一行）ので、二分探索で境目を探す
  function firstIndex(list, test) {
    let lo = 0, hi = list.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (test(list[mid].getBoundingClientRect())) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }
  function topVisibleMsg() {
    const list = msgList();
    const top = viewTop() + 4;
    const i = firstIndex(list, (r) => r.bottom > top);
    return list[i] || null;
  }
  // 画面の下端より下にある投稿の件数。列表示でも全部の列を合わせて数える
  function countBelow() {
    const list = msgList();
    const edge = window.innerHeight - 1;
    return list.length - firstIndex(list, (r) => r.top >= edge);
  }
  const distFromEnd = () => scroller.scrollHeight - (window.scrollY + window.innerHeight);
  // 最後の投稿が画面の中で下まで見えていれば、一番下にいるとみなす
  function nearEnd() {
    const list = msgList();
    if (distFromEnd() <= 8) return true;
    if (!list.length) return false;
    return list[list.length - 1].getBoundingClientRect().bottom <= window.innerHeight + 2;
  }

  let follow = false;
  let anchor = null;
  let autoUntil = 0;
  const autoScrolling = () => performance.now() < autoUntil;

  function capture() {
    if (!flow) return;
    follow = nearEnd();
    const el = follow ? null : topVisibleMsg();
    anchor = el ? { el, top: el.getBoundingClientRect().top } : null;
  }
  function anchorOn(el) {
    if (!follow && el) anchor = { el, top: el.getBoundingClientRect().top };
  }
  function scrollToEnd(smooth) {
    follow = true;
    anchor = null;
    const useSmooth = smooth && !reduceMotion;
    autoUntil = performance.now() + (useSmooth ? 1500 : 150);
    window.scrollTo({ top: scroller.scrollHeight, behavior: useSmooth ? "smooth" : "auto" });
  }
  function restore() {
    if (!flow) return;
    if (follow) {
      if (distFromEnd() > 1) scrollToEnd(autoScrolling());
      return;
    }
    if (anchor && anchor.el.isConnected) {
      const d = anchor.el.getBoundingClientRect().top - anchor.top;
      if (Math.abs(d) >= 1) window.scrollBy(0, d);
    }
  }

  // ---- 一番下の目印：最新まで届いている流れの余白の帯に「ここまでが最新・20:05」を出す（最後の投稿の時刻）。
  // 時刻は今日なら時:分だけ、今日でなければ日付も添える。新しい投稿が足されたら書き換え、日付が変わる時のために 5 秒おきにも見直す
  const endMark = document.querySelector(".end-mark");
  const endDayFmt = new Intl.DateTimeFormat("ja-JP", { month: "long", day: "numeric" });
  const endYearFmt = new Intl.DateTimeFormat("ja-JP", { year: "numeric", month: "long", day: "numeric" });
  function updateEndMark() {
    if (!endMark) return;
    const list = msgList();
    const last = list.length ? list[list.length - 1] : null;
    const iso = last ? last.dataset.t || "" : "";
    const d = new Date(iso);
    if (!last || isNaN(d)) { endMark.hidden = true; return; }
    const now = new Date();
    let label = timeFmt.format(d);
    if (dayKey(d) !== dayKey(now)) label = (d.getFullYear() === now.getFullYear() ? endDayFmt : endYearFmt).format(d) + " " + label;
    const t = endMark.querySelector("time");
    t.dataset.done = "1";
    if (t.getAttribute("datetime") !== iso) {
      t.setAttribute("datetime", iso);
      t.title = "最後の投稿の時刻：" + fullFmt.format(d);
    }
    if (t.textContent !== label) t.textContent = label;
    endMark.hidden = false;
  }
  // 目印が画面に入っている間は丸ボタンを出さない（重ならないように）
  function endMarkInView() {
    return !!endMark && !endMark.hidden && endMark.getBoundingClientRect().top < window.innerHeight;
  }
  updateEndMark();

  // ---- 一番下へ戻る丸ボタン（画面の下の真ん中）。一番下にいないときだけ出し、画面の下端より下にある件数を添える
  let latestBtn = null;
  const ARROW = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M8 2.5v10M3.5 8 8 12.5 12.5 8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  function updateLatest() {
    if (!latestBtn) return;
    const show = !follow && !nearEnd() && !endMarkInView();
    latestBtn.classList.toggle("show", show);
    if (!show) return;
    const n = countBelow();
    const label = n > 0 ? n + "件" : "";
    const span = latestBtn.querySelector(".count");
    if (span.textContent !== label) span.textContent = label;
    latestBtn.classList.toggle("has-count", n > 0);
    latestBtn.setAttribute("aria-label", n > 0 ? "下に " + n + " 件。一番下へ" : "一番下へ");
  }
  if (flow) {
    latestBtn = document.createElement("button");
    latestBtn.type = "button";
    latestBtn.className = "to-latest";
    latestBtn.title = "一番下へ";
    latestBtn.innerHTML = ARROW + '<span class="count"></span>';
    latestBtn.addEventListener("click", () => { scrollToEnd(true); updateLatest(); });
    body.append(latestBtn);
  }

  // ---- 今見ている位置を伝える（エージェントが MCP の view_position で読む）
  // スクロールが止まってから少し待ち、画面に出ている投稿の seq を送る。中身が変わらなければ送らない（D1 の書き込みを抑える）
  // 著者が操作した直後の報告だけ「操作した」とし、最後に操作された画面が「今見ている画面」になる
  const REPORT_DELAY_MS = 1500;
  const INPUT_WINDOW_MS = 3000;
  let lastInput = -1e9;
  let clientId = null;
  if (isFlowPage) {
    try {
      clientId = sessionStorage.getItem("otoori-client");
      if (!clientId) {
        const raw = crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2);
        clientId = raw.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 64);
        sessionStorage.setItem("otoori-client", clientId);
      }
    } catch (_) {
      clientId = null;
    }
  }
  function deviceOf() {
    const ua = navigator.userAgent;
    if (/iPhone|iPod/.test(ua)) return "iPhone";
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return "iPad";
    if (/Android/.test(ua)) return "Android";
    if (/Macintosh|Mac OS X/.test(ua)) return "Mac";
    if (/Windows/.test(ua)) return "Windows";
    if (/Linux/.test(ua)) return "Linux";
    return "その他";
  }
  function visibleSeqs() {
    const list = msgList();
    const i0 = firstIndex(list, (r) => r.bottom > viewTop());
    const i1 = firstIndex(list, (r) => r.top >= window.innerHeight);
    const out = [];
    for (let i = i0; i < i1 && out.length < 100; i++) out.push(Number(list[i].dataset.seq));
    return out;
  }
  let lastReport = "";
  function sendPosition(extra) {
    if (!clientId) return Promise.resolve();
    const b = Object.assign({ client: clientId, device: deviceOf(), page: pageKind, mode: currentMode(), visible: visibleSeqs(), at_end: follow || nearEnd() }, extra);
    const key = JSON.stringify([b.page, b.mode, b.visible, b.at_end]);
    if (key === lastReport && !b.interacted && !b.initial && !b.ack) return Promise.resolve();
    lastReport = key;
    return fetch("/view/position", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(b),
      credentials: "same-origin",
      cache: "no-store",
      keepalive: true,
    }).catch(() => {});
  }
  let reportTimer = 0;
  let reportInteracted = false;
  function scheduleReport(interacted) {
    if (!clientId) return;
    reportInteracted = reportInteracted || !!interacted;
    clearTimeout(reportTimer);
    reportTimer = setTimeout(() => {
      const i = reportInteracted;
      reportInteracted = false;
      if (document.visibilityState === "visible") sendPosition({ interacted: i });
    }, REPORT_DELAY_MS);
  }

  // ---- 目印：投稿の位置で開いた時と、エージェントが画面を動かした時に、その投稿を囲む
  function markFocus(el, flash) {
    for (const x of document.querySelectorAll(".msg.focus")) if (x !== el) x.classList.remove("focus");
    if (!el) return;
    el.classList.add("focus");
    if (flash) { el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash"); }
  }
  // エージェントの指示で、読み込まれている投稿までスクロールする（画面の真ん中に出す）
  function focusTo(el) {
    markFocus(el, true);
    follow = false;
    anchor = null;
    const smooth = !reduceMotion;
    autoUntil = performance.now() + (smooth ? 1500 : 150);
    el.scrollIntoView({ block: "center", behavior: smooth ? "smooth" : "auto" });
    const u = new URL(location.href);
    u.hash = "m" + el.dataset.seq;
    history.replaceState(null, "", u.pathname + u.search + u.hash);
    setTimeout(() => { autoUntil = 0; capture(); updateLatest(); scheduleReport(false); }, smooth ? 1600 : 200);
  }
  let handledGoto = "";
  async function handleGoto(g) {
    if (!g || typeof g.id !== "string" || g.id === handledGoto) return;
    handledGoto = g.id;
    const seq = Number(g.seq);
    if (!Number.isSafeInteger(seq) || seq < 1) return;
    // 受け取ったことを先に伝える（ページを開き直しても、同じ指示で二度動かないように）
    await sendPosition({ interacted: false, ack: g.id });
    const el = document.getElementById("m" + seq);
    if (el && el.classList.contains("msg")) { focusTo(el); return; }
    // 読み込まれていない投稿は、その投稿の位置でページを開き直す
    const mode = currentMode() === "columns" ? "&mode=columns" : "";
    location.assign("/view?around=" + seq + mode + "#m" + seq);
  }

  let ticking = false;
  function scheduleLatest() {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; updateLatest(); });
  }
  if (flow) {
    window.addEventListener("scroll", () => {
      scheduleReport(performance.now() - lastInput < INPUT_WINDOW_MS);
      if (autoScrolling()) {
        if (distFromEnd() > 2) { scheduleLatest(); return; }
        autoUntil = 0;
      }
      capture();
      scheduleLatest();
    }, { passive: true });
    // 自分で動かし始めたら、ページ側の自動の動きはやめる
    for (const type of ["wheel", "touchstart", "mousedown"]) {
      window.addEventListener(type, () => { autoUntil = 0; lastInput = performance.now(); }, { passive: true });
    }
    for (const type of ["touchmove", "keydown", "pointerdown"]) {
      window.addEventListener(type, () => { lastInput = performance.now(); }, { passive: true });
    }
    window.addEventListener("resize", () => { syncHeaderHeight(); restore(); scheduleLatest(); scheduleReport(false); });
    // 中身の高さや幅が変わったら（新着、画像の読み込み、本文の開閉、右ペインの開閉、表示の切り替え）、位置を戻す
    if ("ResizeObserver" in window) {
      new ResizeObserver(() => { restore(); scheduleLatest(); }).observe(document.querySelector("main") || flow);
    }
  } else {
    window.addEventListener("resize", syncHeaderHeight);
  }

  // 最初の位置：投稿へのリンク（#m123）ならその投稿、最新の流れなら一番下、それ以外は上から
  if (live && "scrollRestoration" in history) history.scrollRestoration = "manual";
  const target = location.hash ? document.getElementById(location.hash.slice(1)) : null;
  if (target) {
    if (target.classList.contains("msg")) markFocus(target, false);
    target.scrollIntoView({ block: "center" });
    capture();
  } else if (live) {
    scrollToEnd(false);
  } else {
    capture();
  }
  updateLatest();
  // 開いたことを伝える（開いた画面が「今見ている画面」になる）。画像の読み込みなどで位置が落ち着くのを少し待つ
  if (clientId) setTimeout(() => sendPosition({ interacted: true, initial: true }), 800);

  // ---- 表示の切り替え（ヘッダーの右端）。読み込み直さず、読んでいた投稿の位置を保つ
  function withMode(href, mode) {
    const u = new URL(href, location.href);
    if (u.origin !== location.origin || u.pathname.replace(/\\/+$/, "") !== "/view") return null;
    if (mode === "columns") u.searchParams.set("mode", "columns");
    else u.searchParams.delete("mode");
    return u.pathname + u.search + u.hash;
  }

  function setMode(next) {
    if (!isFlowPage || currentMode() === next) return;
    capture();
    body.dataset.mode = next;
    body.classList.toggle("wide", next === "columns");
    flow.classList.toggle("columns", next === "columns");
    let head = document.getElementById("venues");
    if (next === "columns" && !head) {
      head = document.createElement("div");
      head.id = "venues";
      head.className = "venue-head";
      head.setAttribute("aria-hidden", "true");
      flow.before(head);
    } else if (next === "single") {
      head?.remove();
      flow.style.gridTemplateColumns = "";
      for (const el of flow.children) { el.style.gridRow = ""; el.style.gridColumn = ""; }
    }
    relayout(flow);
    for (const a of document.querySelectorAll("a[href]")) {
      if (a.closest(".modes")) continue;
      const href = withMode(a.getAttribute("href"), next);
      if (href) a.setAttribute("href", href);
    }
    for (const a of document.querySelectorAll(".modes a[data-mode]")) {
      if (a.dataset.mode === next) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    }
    const here = withMode(location.href, next);
    if (here) history.replaceState(null, "", here);
    restore();
    updateLatest();
    scheduleReport(true);
  }

  if (isFlowPage) {
    for (const a of document.querySelectorAll(".modes a[data-mode]")) {
      a.addEventListener("click", (e) => {
        if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
        e.preventDefault();
        setMode(a.dataset.mode === "columns" ? "columns" : "single");
      });
    }
  }

  // ---- 右ペイン：画像や文書のカード、本文中のブロブへのリンクや画像を押すと、ページを移らずに右に開く
  // スマホ幅では CSS で下からの全面のシートになる。修飾キー付きのクリックは、ふつうのリンクとして別のページで開く
  const BLOB_PATH = /^\\/view\\/blob\\/(b_[a-z0-9]+)(\\/raw)?$/;
  const CLOSE = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M3.5 3.5l9 9M12.5 3.5l-9 9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/></svg>';
  let pane = null;
  let paneToken = 0;

  function ensurePane() {
    if (pane) return pane;
    pane = document.createElement("aside");
    pane.className = "pane";
    pane.hidden = true;
    pane.setAttribute("aria-label", "詳細");
    pane.innerHTML = '<div class="pane-head"><div class="pane-title"></div><a class="pane-page" data-no-pane="1" target="_blank" rel="noopener">別のページで開く</a><button type="button" class="pane-close" title="閉じる" aria-label="閉じる">' + CLOSE + '</button></div><div class="pane-body"></div>';
    pane.querySelector(".pane-close").addEventListener("click", closePane);
    body.append(pane);
    return pane;
  }

  function markActive(id) {
    for (const a of document.querySelectorAll("a.blob.active")) a.classList.remove("active");
    if (!id) return;
    for (const a of document.querySelectorAll('a.blob[href="/view/blob/' + id + '"]')) a.classList.add("active");
  }

  async function openPane(id, label, fromEl) {
    const p = ensurePane();
    if (!follow) {
      if (fromEl && !fromEl.closest(".pane")) anchorOn(fromEl);
      else capture();
    }
    p.querySelector(".pane-title").textContent = label || id;
    p.querySelector(".pane-page").setAttribute("href", "/view/blob/" + id);
    const content = p.querySelector(".pane-body");
    content.innerHTML = '<p class="loading">読み込み中…</p>';
    content.scrollTop = 0;
    p.hidden = false;
    body.classList.add("pane-open");
    markActive(id);
    restore();
    const token = ++paneToken;
    try {
      const res = await fetch("/view/blob/" + id + "/panel", { credentials: "same-origin" });
      const html = await res.text();
      if (token !== paneToken) return;
      // 断片はサーバーが組み立てた HTML（Markdown は生の HTML を通さない設定で変換済み）
      content.innerHTML = html;
    } catch (_) {
      if (token === paneToken) content.innerHTML = '<p class="empty">読み込めませんでした。</p>';
    }
  }

  function closePane() {
    if (!pane || pane.hidden) return;
    if (!follow) capture();
    paneToken++;
    pane.hidden = true;
    body.classList.remove("pane-open");
    markActive(null);
    restore();
  }

  document.addEventListener("click", (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    let id = null;
    let label = "";
    const a = e.target.closest("a[href]");
    if (a) {
      if (a.dataset.noPane || a.target === "_blank") return;
      const u = new URL(a.getAttribute("href"), location.href);
      const m = u.origin === location.origin ? BLOB_PATH.exec(u.pathname) : null;
      if (!m || m[2]) return;
      id = m[1];
      label = a.title || a.textContent.trim();
    } else {
      const img = e.target.closest(".md img");
      if (!img) return;
      const u = new URL(img.getAttribute("src") || "", location.href);
      const m = u.origin === location.origin ? BLOB_PATH.exec(u.pathname) : null;
      if (!m) return;
      id = m[1];
      label = img.getAttribute("alt") || "";
    }
    e.preventDefault();
    openPane(id, label, e.target.closest(".msg"));
  });

  // 5 秒おきにお通りを見に行く（流れのページ全部）。
  // ・エージェントからの「この投稿を出して」（view_show）があれば受け取って動く
  // ・最新の流れのページでは、最新の seq が増えていれば断片を取って時刻の位置に入れる
  if (!isFlowPage) return;
  let lastSeq = Number(body.dataset.lastSeq || "0");
  let busy = false;

  async function check() {
    if (busy || document.visibilityState !== "visible") return;
    busy = true;
    try {
      const q = clientId ? "?client=" + encodeURIComponent(clientId) : "";
      const head = await fetch("/view/head" + q, { cache: "no-store", credentials: "same-origin" }).then((r) => r.ok ? r.json() : null);
      if (head && head.goto) await handleGoto(head.goto);
      if (!live || !head || head.head_seq <= lastSeq) return;
      for (let i = 0; i < 20; i++) {
        const mode = currentMode() === "columns" ? "&mode=columns" : "";
        const res = await fetch("/view/fragment?since=" + lastSeq + mode, { cache: "no-store", credentials: "same-origin" });
        if (!res.ok) return;
        const html = await res.text();
        const tpl = document.createElement("template");
        tpl.innerHTML = html;
        const added = [];
        for (const el of Array.from(tpl.content.querySelectorAll(".msg"))) {
          el.classList.add("is-new");
          if (insertSorted(flow, el)) added.push(el);
        }
        for (const el of added) prepare(el);
        relayout(flow);
        updateEndMark();
        document.querySelector(".empty")?.remove();
        lastSeq = Number(res.headers.get("X-Otoori-Last-Seq") || lastSeq);
        // 一番下を見ていれば最新が一番下に出るまで流し、上を読んでいれば位置を戻す
        if (added.length) {
          if (follow) scrollToEnd(true);
          else restore();
        }
        updateLatest();
        if (res.headers.get("X-Otoori-Has-More") !== "1") break;
      }
    } catch (_) {
      // 通信の失敗は次の回に任せる
    } finally {
      busy = false;
    }
  }

  setInterval(() => { updateEndMark(); check(); }, POLL_MS);
  // タブが裏に回っている間は確かめない。戻った時に一度確かめる
  // 前面に戻ったら、その画面を「今見ている画面」として位置を伝える
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    check();
    scheduleReport(true);
  });
})();
`;
