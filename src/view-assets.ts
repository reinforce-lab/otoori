// 閲覧ページの CSS と JavaScript。Worker から配る（別のビルド手順を持ち込まないため）。

export const VIEW_CSS = `
/* チャットの吹き出し。著者は右寄せの淡い色、エージェントは左寄せの薄いグレー。装飾は増やさない */
:root {
  --fg: #1d1d1f; --muted: #6e6e73; --line: #e5e5ea; --bg: #ffffff; --card: #ffffff;
  --accent: #2f5fb3; --label-bg: rgba(0, 0, 0, .06); --code-bg: rgba(0, 0, 0, .05);
  --bubble-agent: #f2f2f4; --bubble-human: #f3d3e0; --bubble-other-line: #d9d9de;
  --collapsed-height: 14em;
}
@media (prefers-color-scheme: dark) {
  :root { --fg: #f2f2f7; --muted: #a1a1a6; --line: #38383a; --bg: #161617; --card: #1f1f21;
          --accent: #8ab4f8; --label-bg: rgba(255, 255, 255, .09); --code-bg: rgba(255, 255, 255, .07);
          --bubble-agent: #262628; --bubble-human: #4a2e3b; --bubble-other-line: #48484c; }
}
* { box-sizing: border-box; }
body { margin: 0; background: var(--bg); color: var(--fg);
  font: 15px/1.7 -apple-system, BlinkMacSystemFont, "Hiragino Sans", "Noto Sans JP", sans-serif; }
a { color: var(--accent); }
header.top { position: sticky; top: 0; z-index: 2; display: flex; gap: 1.5em; align-items: baseline;
  padding: .6em 1em; background: var(--bg); border-bottom: 1px solid var(--line); }
header.top .brand { font-weight: 700; text-decoration: none; color: var(--fg); }
header.top nav a { margin-right: 1em; color: var(--muted); text-decoration: none; }
header.top nav a:hover { color: var(--fg); }
main { max-width: 48em; margin: 0 auto; padding: 1em; }
h1 { font-size: 1.2em; }

.flow { display: flex; flex-direction: column; gap: 1em; }
.day { margin: 1em 0 0; text-align: center; color: var(--muted); font-size: .8em;
  display: flex; align-items: center; gap: .75em; }
.day::before, .day::after { content: ""; flex: 1; border-top: 1px solid var(--line); }

/* 1 件の発言：上に話者名と時刻、下に吹き出し */
.msg { display: flex; flex-direction: column; align-items: flex-start; max-width: 86%; min-width: 0; }
.msg.speaker-human { align-self: flex-end; align-items: flex-end; }
.meta { font-size: .75em; color: var(--muted); margin: 0 .9rem .2em; line-height: 1.5; }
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

.bubble { max-width: 100%; min-width: 0; padding: .55em 1.05em; border-radius: 18px;
  background: var(--bubble-agent); }
.speaker-human .bubble { background: var(--bubble-human); }
.speaker-other .bubble { background: transparent; border: 1px solid var(--bubble-other-line); }
.msg.is-new .bubble { animation: arrive 1.2s ease-out; }
@keyframes arrive { from { box-shadow: 0 0 0 3px var(--accent); } to { box-shadow: 0 0 0 0 transparent; } }

.heading { display: inline-block; font-size: .75em; font-weight: 600; color: var(--muted);
  background: var(--label-bg); border-radius: 6px; padding: 0 .55em; margin: .15em 0 .1em; }
.body { position: relative; overflow-wrap: anywhere; }
.body > :first-child { margin-top: .15em; }
.body > :last-child { margin-bottom: .15em; }
.body p { margin: .5em 0; }
.body.collapsed { max-height: var(--collapsed-height); overflow: hidden; cursor: pointer;
  -webkit-mask-image: linear-gradient(to bottom, #000 55%, transparent);
          mask-image: linear-gradient(to bottom, #000 55%, transparent); }
.body.collapsed::after { content: ""; position: absolute; left: 0; right: 0; bottom: 0; height: 6em;
  -webkit-backdrop-filter: blur(2px); backdrop-filter: blur(2px); }
.toggle { display: block; border: 0; background: none; color: var(--muted); padding: .1em 0 .2em; font: inherit; font-size: .82em; cursor: pointer; }
.toggle:hover { color: var(--fg); }
.md img { max-width: 240px; max-height: 180px; border-radius: 8px; vertical-align: middle; }
.md pre, pre.doc { overflow-x: auto; background: var(--code-bg); padding: .6em .8em; border-radius: 8px; font-size: .88em; }
.md code { font-size: .9em; background: var(--code-bg); border-radius: 4px; padding: .05em .3em; }
.md pre code { background: none; padding: 0; }
.md blockquote { margin-left: 0; padding-left: 1em; border-left: 3px solid var(--line); color: var(--muted); }
.md ul, .md ol { padding-left: 1.4em; }
.md table { border-collapse: collapse; display: block; overflow-x: auto; }
.md th, .md td { border: 1px solid var(--line); padding: .2em .5em; }
.blobs { list-style: none; display: flex; flex-wrap: wrap; gap: .5em; margin: .4em 0 .2em; padding: 0; }
.blob { display: inline-flex; align-items: center; gap: .35em; font-size: .8em; text-decoration: none;
  background: var(--card); border: 1px solid var(--line); border-radius: 8px; padding: .15em .5em; color: var(--fg); max-width: 16em; }
.blob span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.blob.image img { width: 40px; height: 40px; object-fit: cover; border-radius: 4px; }

.older, .newer { display: block; text-align: center; margin: .5em 0 1em; }
.empty, .blobmeta, .range, .versions, .note { color: var(--muted); }
img.full { max-width: 100%; }
.md.doc { background: var(--card); border: 1px solid var(--line); border-radius: 12px; padding: .5em 1em; }
table.confirmed { border-collapse: collapse; width: 100%; font-size: .9em; }
table.confirmed th, table.confirmed td { border-bottom: 1px solid var(--line); padding: .35em .5em; text-align: left; vertical-align: top; }

/* 表示モードの切り替え、venue の札、確定後に届いた分の印 */
.modes { font-size: .85em; color: var(--muted); margin: 0 0 .8em; display: flex; gap: .4em; align-items: baseline; }
.modes strong { color: var(--fg); }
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
.venue-head { display: grid; gap: 0 1em; position: sticky; top: 2.6em; z-index: 1; background: var(--bg);
  border-bottom: 1px solid var(--line); padding: .3em 0; margin-bottom: .5em; font-size: .8em; font-weight: 600; color: var(--muted); }
.venue-head > div { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.flow.columns { display: grid; gap: .6em 1em; align-items: start; }
.flow.columns .msg { max-width: 100%; justify-self: start; align-self: start; }
.flow.columns .msg.speaker-human { justify-self: end; }
.flow.columns .meta .venue { display: none; }

@media (max-width: 600px) {
  main { padding: .75em .6em; }
  .msg { max-width: 94%; }
  .bubble { padding: .5em .9em; border-radius: 16px; }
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
  function layoutColumns(flow) {
    if (!flow.classList.contains("columns")) return;
    const venues = [];
    for (const el of flow.querySelectorAll(":scope > .msg")) {
      const v = el.dataset.venue || "";
      if (!venues.includes(v)) venues.push(v);
    }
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

  // 長い本文は、下をぼかして畳む。クリックで下に伸びる
  function setupCollapse(root) {
    for (const body of root.querySelectorAll(".msg .bubble > .body")) {
      if (body.dataset.ready) continue;
      body.dataset.ready = "1";
      body.classList.add("collapsed");
      if (body.scrollHeight <= body.clientHeight + 4) { body.classList.remove("collapsed"); continue; }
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
        if (body.classList.contains("collapsed") && !e.target.closest("a")) toggle();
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
  prepare(document);
  if (flow) relayout(flow);
  if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView({ block: "center" });

  // 新着の自動追加（最新の流れのページだけ）。5 秒おきに最新の seq を確かめ、増えていれば断片を取って時刻の位置に入れる
  const live = document.body.dataset.live === "1";
  if (!live || !flow) return;
  const mode = document.body.dataset.mode === "columns" ? "&mode=columns" : "";
  let lastSeq = Number(document.body.dataset.lastSeq || "0");
  let busy = false;

  async function check() {
    if (busy || document.visibilityState !== "visible") return;
    busy = true;
    try {
      const head = await fetch("/view/head", { cache: "no-store", credentials: "same-origin" }).then((r) => r.ok ? r.json() : null);
      if (!head || head.head_seq <= lastSeq) return;
      for (let i = 0; i < 20; i++) {
        const res = await fetch("/view/fragment?since=" + lastSeq + mode, { cache: "no-store", credentials: "same-origin" });
        if (!res.ok) return;
        const html = await res.text();
        const nearBottom = window.innerHeight + window.scrollY >= document.body.scrollHeight - 120;
        const tpl = document.createElement("template");
        tpl.innerHTML = html;
        const added = [];
        for (const el of Array.from(tpl.content.querySelectorAll(".msg"))) {
          el.classList.add("is-new");
          if (insertSorted(flow, el)) added.push(el);
        }
        for (const el of added) prepare(el);
        relayout(flow);
        document.querySelector(".empty")?.remove();
        lastSeq = Number(res.headers.get("X-Otoori-Last-Seq") || lastSeq);
        const last = flow.querySelector(":scope > .msg:last-of-type");
        if (nearBottom && added.includes(last)) last.scrollIntoView({ block: "end", behavior: "smooth" });
        if (res.headers.get("X-Otoori-Has-More") !== "1") break;
      }
    } catch (_) {
      // 通信の失敗は次の回に任せる
    } finally {
      busy = false;
    }
  }

  setInterval(check, POLL_MS);
  // タブが裏に回っている間は確かめない。戻った時に一度確かめる
  document.addEventListener("visibilitychange", () => { if (document.visibilityState === "visible") check(); });
})();
`;
