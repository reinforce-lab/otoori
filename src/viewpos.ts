// 閲覧ページの「今見ている位置」と「画面を動かす指示」（SPEC 追記47、仕様書 7.5 節）。
// ・閲覧ページは、スクロールが止まった時などに、画面に出ている投稿の範囲を POST /view/position で伝える
// ・エージェントは view_position でそれを読み、view_show で「この投稿を出して」と頼む
// ・閲覧ページは 5 秒おきの /view/head のついでに指示を受け取り、受け取ったことを伝えてから動く
// 「今見ている画面」は、最後に著者が操作した画面（interacted_at が一番新しい行）とする。
import type { Agent, Env } from "./env";
import { invalid, OtooriError } from "./errors";

/** 指示はこの時間を過ぎたら古いとみなし、画面には渡さない（裏にあったタブが後で前に出て、急に動かないように） */
export const GOTO_TTL_MS = 5 * 60_000;
/** view_show が、画面が受け取るのを待つ長さ。閲覧ページは 5 秒おきに見に来る */
export const SHOW_WAIT_MS = 8_000;
const SHOW_POLL_MS = 1_000;
/** これより古い行は、閲覧ページが開かれた時についでに消す */
const CLIENT_KEEP_MS = 7 * 24 * 3600_000;
const VISIBLE_MAX = 100;

const DEVICES = ["Mac", "iPhone", "iPad", "Android", "Windows", "Linux", "その他"] as const;
const PAGES = ["latest", "around", "at"] as const;
const MODES = ["single", "columns"] as const;

const PAGE_LABEL: Record<string, string> = {
  latest: "最新の流れ（新着が自動で足される）",
  around: "投稿の位置で開いたページ",
  at: "さかのぼって開いたページ",
};

interface ClientRow {
  client_id: string;
  device: string;
  page: string;
  mode: string;
  visible: string;
  at_end: number;
  reported_at: string;
  interacted_at: string;
  goto_seq: number | null;
  goto_id: string | null;
  goto_at: string | null;
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/;
const GOTO_ID = /^g_[a-z0-9]{8,32}$/;

export function isClientId(v: unknown): v is string {
  return typeof v === "string" && CLIENT_ID.test(v);
}

function oneOf<T extends string>(v: unknown, list: readonly T[], fallback: T): T {
  return typeof v === "string" && (list as readonly string[]).includes(v) ? (v as T) : fallback;
}

/** 閲覧の URL。PUBLIC_URL があれば完全な URL、なければパスだけ */
export function viewUrl(env: Env, seq: number, mode?: string): string {
  const base = (env.PUBLIC_URL ?? "").replace(/\/+$/, "");
  const m = mode === "columns" ? "&mode=columns" : "";
  return `${base}/view?around=${seq}${m}#m${seq}`;
}

/** エージェントが自分で組み立てる時の形（read・peek・search の seq を {seq} に入れる） */
export function viewUrlTemplate(env: Env): string {
  const base = (env.PUBLIC_URL ?? "").replace(/\/+$/, "");
  return `${base}/view?around={seq}#m{seq}`;
}

// ---------------------------------------------------------------- 閲覧ページの側

export interface PositionReport {
  client: string;
  device: string;
  page: string;
  mode: string;
  visible: number[];
  at_end: boolean;
  interacted: boolean;
  initial: boolean;
  ack: string | null;
}

export function parsePositionReport(input: unknown): PositionReport {
  if (!isObject(input)) throw invalid("invalid_position", "本文は JSON のオブジェクトにしてください");
  if (!isClientId(input.client)) throw invalid("invalid_position", "client がありません");
  const visible: number[] = [];
  if (Array.isArray(input.visible)) {
    for (const v of input.visible.slice(0, VISIBLE_MAX)) {
      if (Number.isSafeInteger(v) && (v as number) > 0) visible.push(v as number);
    }
  }
  return {
    client: input.client,
    device: oneOf(input.device, DEVICES, "その他"),
    page: oneOf(input.page, PAGES, "latest"),
    mode: oneOf(input.mode, MODES, "single"),
    visible,
    at_end: input.at_end === true,
    interacted: input.interacted === true,
    initial: input.initial === true,
    ack: typeof input.ack === "string" && GOTO_ID.test(input.ack) ? input.ack : null,
  };
}

/**
 * 位置を書く。行が一つ増えるか上書きされるだけ（書き込みは一回の報告で 1 行、操作の時刻が変わる時は索引も 1 行）。
 * 受け取った指示（ack）があれば、同じ文で消す。開いた時（initial）だけ、古い行の掃除をする
 */
export async function savePosition(env: Env, r: PositionReport, now = new Date().toISOString()): Promise<void> {
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO view_clients (client_id, device, page, mode, visible, at_end, reported_at, interacted_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)
       ON CONFLICT(client_id) DO UPDATE SET
         device = excluded.device, page = excluded.page, mode = excluded.mode, visible = excluded.visible,
         at_end = excluded.at_end, reported_at = excluded.reported_at,
         interacted_at = CASE WHEN ?8 THEN excluded.reported_at ELSE view_clients.interacted_at END,
         goto_seq = CASE WHEN ?9 IS NOT NULL AND view_clients.goto_id = ?9 THEN NULL ELSE view_clients.goto_seq END,
         goto_at  = CASE WHEN ?9 IS NOT NULL AND view_clients.goto_id = ?9 THEN NULL ELSE view_clients.goto_at END,
         goto_id  = CASE WHEN ?9 IS NOT NULL AND view_clients.goto_id = ?9 THEN NULL ELSE view_clients.goto_id END`,
    ).bind(
      r.client,
      r.device,
      r.page,
      r.mode,
      JSON.stringify(r.visible),
      r.at_end ? 1 : 0,
      now,
      r.interacted || r.initial ? 1 : 0,
      r.ack,
    ),
  ];
  if (r.initial) {
    const cutoff = new Date(Date.parse(now) - CLIENT_KEEP_MS).toISOString();
    stmts.push(env.DB.prepare("DELETE FROM view_clients WHERE reported_at < ? AND client_id <> ?").bind(cutoff, r.client));
  }
  await env.DB.batch(stmts);
}

/** /view/head のついでに渡す、この画面への指示。古い指示は渡さない */
export async function pendingGoto(env: Env, client: string, now = Date.now()): Promise<{ id: string; seq: number } | null> {
  const row = await env.DB.prepare("SELECT goto_id, goto_seq, goto_at FROM view_clients WHERE client_id = ?")
    .bind(client)
    .first<{ goto_id: string | null; goto_seq: number | null; goto_at: string | null }>();
  if (!row || !row.goto_id || row.goto_seq === null || !row.goto_at) return null;
  if (now - Date.parse(row.goto_at) > GOTO_TTL_MS) return null;
  return { id: row.goto_id, seq: row.goto_seq };
}

// ---------------------------------------------------------------- エージェントの側（MCP のツール）

async function screens(env: Env): Promise<ClientRow[]> {
  const { results } = await env.DB.prepare(
    "SELECT * FROM view_clients ORDER BY interacted_at DESC LIMIT 5",
  ).all<ClientRow>();
  return results;
}

function secondsSince(iso: string, now: number) {
  return Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
}

function screenOut(env: Env, r: ClientRow, now: number) {
  let visible: number[] = [];
  try {
    const v = JSON.parse(r.visible);
    if (Array.isArray(v)) visible = v.filter((x) => Number.isSafeInteger(x));
  } catch {
    // 壊れた行は空として扱う
  }
  const pending = r.goto_id && r.goto_seq !== null && r.goto_at && now - Date.parse(r.goto_at) <= GOTO_TTL_MS;
  return {
    device: r.device,
    page: r.page,
    page_label: PAGE_LABEL[r.page] ?? r.page,
    mode: r.mode,
    visible_seqs: visible,
    first_seq: visible.length ? visible[0] : null,
    last_seq: visible.length ? visible[visible.length - 1] : null,
    at_end: r.at_end === 1,
    reported_at: r.reported_at,
    seconds_since_report: secondsSince(r.reported_at, now),
    last_interaction_at: r.interacted_at,
    seconds_since_interaction: secondsSince(r.interacted_at, now),
    ...(pending ? { pending_show: { seq: r.goto_seq, requested_at: r.goto_at } } : {}),
    ...(visible.length ? { view_url: viewUrl(env, visible[Math.floor(visible.length / 2)], r.mode) } : {}),
  };
}

export async function viewPosition(env: Env, _agent: Agent, _input: unknown) {
  const now = Date.now();
  const rows = await screens(env);
  if (!rows.length) {
    return {
      viewing: null,
      note: "閲覧ページから位置が届いたことがありません（著者がまだお通りの閲覧ページを開いていないか、7 日より前のことです）。",
      view_url_template: viewUrlTemplate(env),
    };
  }
  const [current, ...others] = rows;
  return {
    viewing: screenOut(env, current, now),
    other_screens: others.map((r) => ({
      device: r.device,
      last_interaction_at: r.interacted_at,
      seconds_since_interaction: secondsSince(r.interacted_at, now),
    })),
    note:
      "viewing は、最後に著者が操作した画面の、最後に届いた位置。visible_seqs は画面に出ていた投稿の seq を、表示の上から順に並べたもの（列表示では時刻の順なので seq は飛ぶ）。画面を閉じても最後の位置は残るので、seconds_since_report で鮮度を判断する。",
    view_url_template: viewUrlTemplate(env),
  };
}

function seqOf(v: unknown): number {
  const n = typeof v === "string" && /^\d{1,15}$/.test(v.trim()) ? Number(v.trim()) : v;
  if (!Number.isSafeInteger(n) || (n as number) < 1) throw invalid("invalid_seq", "seq は 1 以上の整数で指定してください");
  return n as number;
}

function gotoId() {
  const bytes = crypto.getRandomValues(new Uint8Array(10));
  return "g_" + Array.from(bytes, (b) => (b % 36).toString(36)).join("");
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function viewShow(env: Env, _agent: Agent, input: unknown, opts: { waitMs?: number } = {}) {
  const q = isObject(input) ? input : {};
  const seq = seqOf(q.seq);
  const exists = await env.DB.prepare("SELECT seq FROM messages WHERE seq = ?").bind(seq).first();
  if (!exists) throw new OtooriError("not_found", `seq ${seq} の投稿はありません`, 404);
  const wait = q.wait === false ? 0 : (opts.waitMs ?? SHOW_WAIT_MS);

  const now = Date.now();
  const target = (await screens(env))[0];
  if (!target) {
    return {
      seq,
      delivered: false,
      reason: "no_screen",
      note: "閲覧ページから位置が届いたことがないので、動かす画面がありません。view_url を著者に渡せば、その投稿の位置で開けます。",
      view_url: viewUrl(env, seq),
    };
  }
  const id = gotoId();
  const at = new Date(now).toISOString();
  await env.DB.prepare("UPDATE view_clients SET goto_seq = ?, goto_id = ?, goto_at = ? WHERE client_id = ?")
    .bind(seq, id, at, target.client_id)
    .run();

  // 画面が受け取ると goto_id が消える。受け取るまで少し待つ（1 秒おきに 1 行を読む）
  let delivered = false;
  for (let waited = 0; waited < wait; waited += SHOW_POLL_MS) {
    await sleep(SHOW_POLL_MS);
    const row = await env.DB.prepare("SELECT goto_id FROM view_clients WHERE client_id = ?")
      .bind(target.client_id)
      .first<{ goto_id: string | null }>();
    if (!row || row.goto_id !== id) {
      delivered = !!row;
      break;
    }
  }
  const screen = {
    device: target.device,
    last_interaction_at: target.interacted_at,
    seconds_since_interaction: secondsSince(target.interacted_at, now),
  };
  return {
    seq,
    delivered,
    screen,
    note: delivered
      ? "画面が受け取りました。その投稿が画面に読み込まれていればそこまでスクロールし、なければその投稿の位置でページを開き直します。目印が付きます。"
      : wait === 0
        ? `指示を置きました。画面は 5 秒おきに見に来ます（${GOTO_TTL_MS / 60_000} 分を過ぎた指示は捨てます）。`
        : `まだ画面が受け取っていません。タブが裏にあるか閉じている可能性があります。前に出れば受け取ります（${GOTO_TTL_MS / 60_000} 分を過ぎた指示は捨てます）。view_url を著者に渡すこともできます。`,
    view_url: viewUrl(env, seq, target.mode),
  };
}
