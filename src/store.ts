// お通りの中核：保存と読み出し。MCP と素の HTTP は、ここにある関数を呼ぶ薄い層になる。
import {
  foldLongBody,
  isImageType,
  MAX_BLOBS_PER_MESSAGE,
  prepareNewBlob,
  resolveLocalRefs,
  type NewBlob,
  type PreparedBlob,
} from "./blobs";
import type { Agent, Env } from "./env";
import { invalid, OtooriError } from "./errors";
import { nowUtc, toRange, toUtc, type UtcRange } from "./time";
import { bytesToBase64, charLength, randomId } from "./util";

export const MAX_MESSAGES_PER_APPEND = 100;
export const MAX_MESSAGES_PER_CONFIRM = 2000;
export const HEADING_MAX = 120;
/** 本文そのものの上限。2,000 字を超えた分はブロブに畳むので、畳んだ後の続きが 512KB に収まる程度 */
export const BODY_MAX_CHARS = 200_000;
const SPEAKERS = ["human", "agent", "other"] as const;
type Speaker = (typeof SPEAKERS)[number];

// ---------------------------------------------------------------- 入力の検証

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function speakerOf(v: unknown, where: string): Speaker {
  if (typeof v === "string" && (SPEAKERS as readonly string[]).includes(v)) return v as Speaker;
  throw invalid("invalid_speaker", `${where}.speaker は human / agent / other のどれかにしてください`);
}

function headingOf(v: unknown, where: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw invalid("invalid_heading", `${where}.heading は文字列で指定してください`);
  const s = v.trim();
  if (!s) return null;
  if (charLength(s) > HEADING_MAX) {
    throw invalid("invalid_heading", `${where}.heading は ${HEADING_MAX} 字までです`, { length: charLength(s) });
  }
  return s;
}

function bodyOf(v: unknown, where: string): string {
  if (typeof v !== "string" || !v.trim()) throw invalid("body_required", `${where}.body がありません`);
  if (charLength(v) > BODY_MAX_CHARS) {
    throw new OtooriError("body_too_large", `${where}.body が長すぎます（${BODY_MAX_CHARS} 字まで）`, 413);
  }
  return v;
}

function blobListOf(v: unknown, where: string): Record<string, unknown>[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw invalid("invalid_blobs", `${where}.blobs は配列で指定してください`);
  if (v.length > MAX_BLOBS_PER_MESSAGE) {
    throw invalid("too_many_blobs", `${where}.blobs は ${MAX_BLOBS_PER_MESSAGE} 個までです`, { count: v.length });
  }
  return v.map((b, i) => {
    if (!isObject(b)) throw invalid("invalid_blobs", `${where}.blobs[${i}] はオブジェクトで指定してください`);
    return b;
  });
}

function limitOf(v: unknown, def: number, max: number): number {
  if (v === undefined || v === null || v === "") return def;
  const n = typeof v === "string" ? Number(v) : v;
  if (typeof n !== "number" || !Number.isInteger(n) || n < 1 || n > max) {
    throw invalid("invalid_limit", `limit は 1〜${max} の整数で指定してください`);
  }
  return n;
}

function cursorOf(v: unknown, field: string): number {
  const s = typeof v === "number" ? String(v) : v;
  if (typeof s !== "string" || !/^\d{1,15}$/.test(s)) {
    throw invalid("invalid_cursor", `${field} はカーソル（seq の数字）で指定してください`);
  }
  return Number(s);
}

function detailOf(v: unknown): "full" | "headings" {
  if (v === undefined || v === null || v === "" || v === "full") return "full";
  if (v === "headings") return "headings";
  throw invalid("invalid_detail", "detail は full か headings にしてください");
}

function boolOf(v: unknown, field: string): boolean {
  if (v === undefined || v === null || v === "") return false;
  if (typeof v === "boolean") return v;
  if (v === "true" || v === "1") return true;
  if (v === "false" || v === "0") return false;
  throw invalid("invalid_boolean", `${field} は true か false で指定してください`);
}

// ---------------------------------------------------------------- 出力の形

export interface BlobRef {
  blob_id: string;
  label: string;
  content_type: string;
  bytes: number;
}

export interface MessageOut {
  seq: number;
  posted_by: string;
  received_at: string;
  occurred_at?: string;
  speaker: string;
  heading?: string;
  body?: string;
  redactions?: number;
  following_count?: number;
  blobs: BlobRef[];
}

export interface MessageRow {
  seq: number;
  posted_by: string;
  received_at: string;
  occurred_at: string | null;
  speaker: string;
  heading: string | null;
  body: string;
  redactions?: number;
  following_count?: number;
}

function toOut(row: MessageRow, blobs: BlobRef[], detail: "full" | "headings"): MessageOut {
  const out: MessageOut = {
    seq: row.seq,
    posted_by: row.posted_by,
    received_at: row.received_at,
    speaker: row.speaker,
    blobs,
  };
  if (row.occurred_at) out.occurred_at = row.occurred_at;
  if (row.heading) out.heading = row.heading;
  if (detail === "full") out.body = row.body;
  if (row.redactions !== undefined) out.redactions = row.redactions;
  if (row.following_count !== undefined && row.following_count !== null) out.following_count = row.following_count;
  return out;
}

export async function blobsForMessages(env: Env, seqs: number[]): Promise<Map<number, BlobRef[]>> {
  const map = new Map<number, BlobRef[]>();
  if (!seqs.length) return map;
  const { results } = await env.DB.prepare(
    `SELECT mb.seq, mb.blob_id, mb.label, b.content_type, b.bytes
       FROM message_blobs mb JOIN blobs b ON b.id = mb.blob_id
      WHERE mb.seq IN (SELECT value FROM json_each(?))
      ORDER BY mb.seq, mb.position`,
  )
    .bind(JSON.stringify(seqs))
    .all<{ seq: number; blob_id: string; label: string; content_type: string; bytes: number }>();
  for (const r of results) {
    const list = map.get(r.seq) ?? [];
    list.push({ blob_id: r.blob_id, label: r.label, content_type: r.content_type, bytes: r.bytes });
    map.set(r.seq, list);
  }
  return map;
}

async function headSeq(env: Env): Promise<number> {
  const row = await env.DB.prepare("SELECT coalesce(max(seq), 0) AS head FROM messages").first<{ head: number }>();
  return row?.head ?? 0;
}

export async function getHead(env: Env): Promise<number> {
  return headSeq(env);
}

function blobInsert(env: Env, blob: NewBlob, agent: Agent, now: string): D1PreparedStatement {
  return env.DB.prepare(
    "INSERT INTO blobs (id, content_type, bytes, sha256, data, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).bind(blob.id, blob.content_type, blob.bytes, blob.sha256, blob.data, agent.id, now);
}

// ---------------------------------------------------------------- append

interface PreparedMessage {
  speaker: Speaker;
  heading: string | null;
  body: string;
  occurred_at: string | null;
  blobs: PreparedBlob[];
  folded: boolean;
}

export interface AppendResult {
  first_seq: number;
  last_seq: number;
  received_at: string;
  blob_ids: string[][];
  folded_bodies: number;
  replayed?: boolean;
}

async function prepareAppendMessage(m: unknown, i: number): Promise<PreparedMessage> {
  const where = `messages[${i}]`;
  if (!isObject(m)) throw invalid("invalid_message", `${where} はオブジェクトで指定してください`);
  const speaker = speakerOf(m.speaker, where);
  const rawBody = bodyOf(m.body, where);
  const heading = headingOf(m.heading, where);
  const occurred_at = m.occurred_at === undefined || m.occurred_at === null ? null : toUtc(m.occurred_at, `${where}.occurred_at`);
  const blobs: PreparedBlob[] = [];
  const inputs = blobListOf(m.blobs, where);
  for (let j = 0; j < inputs.length; j++) {
    blobs.push(await prepareNewBlob(inputs[j], j, `${where}.blobs[${j}]`));
  }
  const resolved = resolveLocalRefs(rawBody, blobs, where);
  const { body, folded } = await foldLongBody(resolved, where);
  if (folded) blobs.push(folded);
  return { speaker, heading, body, occurred_at, blobs, folded: !!folded };
}

async function replayBatch(env: Env, agentId: string, key: string): Promise<AppendResult | null> {
  const batch = await env.DB.prepare(
    "SELECT id, received_at, first_seq, last_seq FROM batches WHERE posted_by = ? AND idem_key = ?",
  )
    .bind(agentId, key)
    .first<{ id: string; received_at: string; first_seq: number; last_seq: number }>();
  if (!batch) return null;
  const { results } = await env.DB.prepare("SELECT seq FROM messages WHERE batch_id = ? ORDER BY seq")
    .bind(batch.id)
    .all<{ seq: number }>();
  const blobs = await blobsForMessages(
    env,
    results.map((r) => r.seq),
  );
  return {
    first_seq: batch.first_seq,
    last_seq: batch.last_seq,
    received_at: batch.received_at,
    blob_ids: results.map((r) => (blobs.get(r.seq) ?? []).map((b) => b.blob_id)),
    folded_bodies: 0,
    replayed: true,
  };
}

export async function append(env: Env, agent: Agent, input: unknown): Promise<AppendResult> {
  if (!isObject(input)) throw invalid("invalid_input", "入力はオブジェクトで指定してください");
  const list = input.messages;
  if (!Array.isArray(list) || list.length === 0) {
    throw invalid("messages_required", "messages に 1 件以上のメッセージを入れてください");
  }
  if (list.length > MAX_MESSAGES_PER_APPEND) {
    throw invalid("too_many_messages", `1 回の append は ${MAX_MESSAGES_PER_APPEND} 件までです`, { count: list.length });
  }
  let idemKey: string | null = null;
  if (input.idempotency_key !== undefined && input.idempotency_key !== null) {
    if (typeof input.idempotency_key !== "string" || !input.idempotency_key || input.idempotency_key.length > 200) {
      throw invalid("invalid_idempotency_key", "idempotency_key は 1〜200 字の文字列で指定してください");
    }
    idemKey = input.idempotency_key;
    const replay = await replayBatch(env, agent.id, idemKey);
    if (replay) return replay;
  }

  const prepared: PreparedMessage[] = [];
  for (let i = 0; i < list.length; i++) prepared.push(await prepareAppendMessage(list[i], i));

  const now = nowUtc();
  const limit = Number(env.RATE_LIMIT_PER_HOUR ?? "600") || 600;
  const hourAgo = new Date(Date.parse(now) - 3600_000).toISOString();
  const recent = await env.DB.prepare("SELECT count(*) AS n FROM messages WHERE posted_by = ? AND received_at >= ?")
    .bind(agent.id, hourAgo)
    .first<{ n: number }>();
  if ((recent?.n ?? 0) + prepared.length > limit) {
    throw new OtooriError("rate_limited", `1 時間あたりの投稿の上限（${limit} 件）を超えます。しばらく待ってから送ってください`, 429, {
      limit_per_hour: limit,
      recent: recent?.n ?? 0,
    });
  }

  const batchId = randomId("t_", 16);
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare("INSERT INTO batches (id, posted_by, idem_key, received_at) VALUES (?, ?, ?, ?)").bind(
      batchId,
      agent.id,
      idemKey,
      now,
    ),
  ];
  const messageStmtIndex: number[] = [];
  for (const m of prepared) {
    for (const b of m.blobs) if (b.kind === "new") stmts.push(blobInsert(env, b, agent, now));
    messageStmtIndex.push(stmts.length);
    stmts.push(
      env.DB.prepare(
        "INSERT INTO messages (posted_by, received_at, occurred_at, speaker, heading, body, batch_id) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).bind(agent.id, now, m.occurred_at, m.speaker, m.heading, m.body, batchId),
    );
    m.blobs.forEach((b, position) => {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO message_blobs (seq, position, blob_id, label)
           VALUES ((SELECT max(seq) FROM messages WHERE batch_id = ?), ?, ?, ?)`,
        ).bind(batchId, position, b.id, b.label),
      );
    });
  }
  stmts.push(
    env.DB.prepare(
      `UPDATE batches SET first_seq = (SELECT min(seq) FROM messages WHERE batch_id = ?1),
                          last_seq  = (SELECT max(seq) FROM messages WHERE batch_id = ?1)
        WHERE id = ?1`,
    ).bind(batchId),
  );

  let results: D1Result[];
  try {
    // D1 の batch は一つのトランザクションとして反映される。途中で失敗したら何も残らない
    results = await env.DB.batch(stmts);
  } catch (e) {
    if (idemKey && /UNIQUE/i.test(String(e))) {
      const replay = await replayBatch(env, agent.id, idemKey);
      if (replay) return replay;
    }
    throw e;
  }
  const seqs = messageStmtIndex.map((i) => Number(results[i].meta.last_row_id));
  return {
    first_seq: seqs[0],
    last_seq: seqs[seqs.length - 1],
    received_at: now,
    blob_ids: prepared.map((m) => m.blobs.map((b) => b.id)),
    folded_bodies: prepared.filter((m) => m.folded).length,
  };
}

// ---------------------------------------------------------------- read

export interface ReadResult {
  messages: MessageOut[];
  next_cursor: string;
  has_more: boolean;
  head_cursor: string;
  confirmed_labels_in_range: string[];
}

const FOLLOWING_COUNT_SQL = (extra: string) => `(
  SELECT count(*) FROM messages x
   WHERE x.seq >= m.seq
     AND x.seq < coalesce((SELECT min(h.seq) FROM messages h WHERE h.heading IS NOT NULL AND h.seq > m.seq), 9223372036854775807)
     AND x.seq <= ?head ${extra}
) AS following_count`;

async function confirmedLabelsOverlapping(env: Env, from: string, toExclusive: string): Promise<string[]> {
  const { results } = await env.DB.prepare(
    `SELECT label, min(range_from) AS f FROM confirmed_logs
      WHERE range_from < ? AND range_to > ? GROUP BY label ORDER BY f, label`,
  )
    .bind(toExclusive, from)
    .all<{ label: string }>();
  return results.map((r) => r.label);
}

export async function read(env: Env, agent: Agent, input: unknown): Promise<ReadResult> {
  const q = isObject(input) ? input : {};
  const hasSince = q.since !== undefined && q.since !== null && q.since !== "";
  const hasRange = q.range !== undefined && q.range !== null;
  const sinceMine = boolOf(q.since_my_last_post, "since_my_last_post");
  if (hasRange && sinceMine) {
    throw invalid("conflicting_modes", "range と since_my_last_post は同時に使えません。since はどちらとも組み合わせられます");
  }
  const detail = detailOf(q.detail);
  const excludeSelf = boolOf(q.exclude_self, "exclude_self");
  const latestMode = !hasSince && !hasRange && !sinceMine;
  const limit = limitOf(q.limit, latestMode ? 50 : 100, 500);
  const range: UtcRange | null = hasRange ? toRange(q.range) : null;

  const head = await headSeq(env);
  const conds: string[] = ["m.seq <= ?head"];
  const params: Record<string, unknown> = { head };
  let lowerBound = 0;
  if (hasSince) lowerBound = cursorOf(q.since, "since");
  if (sinceMine) {
    const row = await env.DB.prepare("SELECT coalesce(max(seq), 0) AS s FROM messages WHERE posted_by = ?")
      .bind(agent.id)
      .first<{ s: number }>();
    lowerBound = Math.max(lowerBound, row?.s ?? 0);
  }
  conds.push("m.seq > ?lower");
  params.lower = lowerBound;
  let rangeCond = "";
  if (range) {
    rangeCond = "AND x.received_at >= ?from AND x.received_at < ?to";
    conds.push("m.received_at >= ?from", "m.received_at < ?to");
    params.from = range.from;
    params.to = range.to;
  }
  if (excludeSelf || sinceMine) {
    conds.push("m.posted_by <> ?me");
    params.me = agent.id;
  }
  if (detail === "headings") conds.push("m.heading IS NOT NULL");

  const cols = `m.seq, m.posted_by, m.received_at, m.occurred_at, m.speaker, m.heading, m.body${
    detail === "headings" ? `, ${FOLLOWING_COUNT_SQL(rangeCond)}` : ""
  }`;
  const order = latestMode ? "DESC" : "ASC";
  const sql = `SELECT ${cols} FROM messages m WHERE ${conds.join(" AND ")} ORDER BY m.seq ${order} LIMIT ?limit`;
  params.limit = limit + 1;
  const { results } = await bindNamed(env, sql, params).all<MessageRow>();
  let rows = results;
  const hasMore = !latestMode && rows.length > limit;
  rows = rows.slice(0, limit);
  if (latestMode) rows.reverse();

  const blobs = await blobsForMessages(
    env,
    rows.map((r) => r.seq),
  );
  const messages = rows.map((r) => toOut(r, blobs.get(r.seq) ?? [], detail));

  let next: number;
  if (hasMore) {
    next = rows[rows.length - 1].seq;
  } else if (range) {
    const row = await env.DB.prepare(
      "SELECT coalesce(max(seq), ?) AS s FROM messages WHERE seq <= ? AND seq > ? AND received_at >= ? AND received_at < ?",
    )
      .bind(lowerBound, head, lowerBound, range.from, range.to)
      .first<{ s: number }>();
    next = row?.s ?? lowerBound;
  } else {
    next = Math.max(head, lowerBound);
  }

  let labels: string[] = [];
  if (range) labels = await confirmedLabelsOverlapping(env, range.from, range.to);
  else if (messages.length) {
    const last = messages[messages.length - 1].received_at;
    labels = await confirmedLabelsOverlapping(env, messages[0].received_at, new Date(Date.parse(last) + 1).toISOString());
  }

  return {
    messages,
    next_cursor: String(next),
    has_more: hasMore,
    head_cursor: String(head),
    confirmed_labels_in_range: labels,
  };
}

/** ?name 形式の名前付き引数を、位置引数に直して bind する（D1 は ?NNN をサポートする） */
function bindNamed(env: Env, sql: string, params: Record<string, unknown>): D1PreparedStatement {
  const names = Object.keys(params);
  const text = sql.replace(/\?([a-z]+)/g, (_m, name: string) => {
    const i = names.indexOf(name);
    if (i < 0) throw new Error(`unbound parameter ${name}`);
    return `?${i + 1}`;
  });
  return env.DB.prepare(text).bind(...names.map((n) => params[n]));
}

// ---------------------------------------------------------------- read_blob

export interface BlobOut {
  blob_id: string;
  content_type: string;
  bytes: number;
  text?: string;
  data_base64?: string;
}

export async function getBlobBytes(
  env: Env,
  id: string,
): Promise<{ id: string; content_type: string; bytes: number; data: Uint8Array } | null> {
  if (typeof id !== "string" || !/^b_[a-z0-9]{1,40}$/.test(id)) return null;
  const row = await env.DB.prepare("SELECT id, content_type, bytes, data FROM blobs WHERE id = ?")
    .bind(id)
    .first<{ id: string; content_type: string; bytes: number; data: ArrayBuffer | number[] }>();
  if (!row) return null;
  const data = row.data instanceof ArrayBuffer ? new Uint8Array(row.data) : Uint8Array.from(row.data as number[]);
  return { id: row.id, content_type: row.content_type, bytes: row.bytes, data };
}

export async function readBlob(env: Env, input: unknown): Promise<BlobOut> {
  const id = isObject(input) ? input.blob_id : undefined;
  if (typeof id !== "string") throw invalid("blob_id_required", "blob_id を指定してください");
  const blob = await getBlobBytes(env, id);
  if (!blob) throw new OtooriError("not_found", `ブロブ ${id} はありません`, 404);
  const out: BlobOut = { blob_id: blob.id, content_type: blob.content_type, bytes: blob.bytes };
  if (isImageType(blob.content_type)) out.data_base64 = bytesToBase64(blob.data);
  else out.text = new TextDecoder().decode(blob.data);
  return out;
}

// ---------------------------------------------------------------- confirm

export interface ConfirmResult {
  confirmed_id: number;
  label: string;
  version: number;
  message_count: number;
}

interface PreparedConfirmMessage {
  seq: number;
  speaker: Speaker;
  heading: string | null;
  body: string;
  redactions: number;
  blobs: PreparedBlob[];
}

export async function confirm(env: Env, agent: Agent, input: unknown): Promise<ConfirmResult> {
  if (!isObject(input)) throw invalid("invalid_input", "入力はオブジェクトで指定してください");
  const label = typeof input.label === "string" ? input.label.trim() : "";
  if (!label || charLength(label) > 64) throw invalid("invalid_label", "label は 1〜64 字で指定してください");
  const range = toRange(input.range);
  let note: string | null = null;
  if (input.note !== undefined && input.note !== null) {
    if (typeof input.note !== "string" || charLength(input.note) > 2000) {
      throw invalid("invalid_note", "note は 2,000 字までの文字列で指定してください");
    }
    note = input.note;
  }
  const list = input.messages;
  if (!Array.isArray(list)) throw invalid("messages_required", "messages を配列で指定してください");
  if (list.length > MAX_MESSAGES_PER_CONFIRM) {
    throw invalid("too_many_messages", `1 回の confirm は ${MAX_MESSAGES_PER_CONFIRM} 件までです`, { count: list.length });
  }

  // 範囲内の生ログと一対一に対応しているか（仕様書 4.4 節）
  const { results: rawRows } = await env.DB.prepare(
    "SELECT seq FROM messages WHERE received_at >= ? AND received_at < ? ORDER BY seq",
  )
    .bind(range.from, range.to)
    .all<{ seq: number }>();
  const raw = rawRows.map((r) => r.seq);
  const given = list.map((m, i) => {
    if (!isObject(m)) throw invalid("invalid_message", `messages[${i}] はオブジェクトで指定してください`);
    return cursorOf(m.seq, `messages[${i}].seq`);
  });
  const rawSet = new Set(raw);
  const givenSet = new Set(given);
  const missing = raw.filter((s) => !givenSet.has(s));
  const extra = given.filter((s) => !rawSet.has(s));
  const duplicated = given.filter((s, i) => given.indexOf(s) !== i);
  const ordered = given.every((s, i) => i === 0 || given[i - 1] < s);
  if (missing.length || extra.length || duplicated.length || !ordered) {
    throw new OtooriError(
      "seq_mismatch",
      "messages の seq が、範囲内の生ログと一対一に対応していません（すべて一度ずつ、昇順で並べてください）",
      409,
      { missing, extra, duplicated: [...new Set(duplicated)], ordered, expected_count: raw.length },
    );
  }

  const prepared: PreparedConfirmMessage[] = [];
  const existingIds = new Set<string>();
  for (let i = 0; i < list.length; i++) {
    const m = list[i] as Record<string, unknown>;
    const where = `messages[${i}]`;
    const speaker = speakerOf(m.speaker, where);
    const heading = headingOf(m.heading, where);
    const rawBody = bodyOf(m.body, where);
    let redactions = 0;
    if (m.redactions !== undefined && m.redactions !== null) {
      if (typeof m.redactions !== "number" || !Number.isInteger(m.redactions) || m.redactions < 0) {
        throw invalid("invalid_redactions", `${where}.redactions は 0 以上の整数で指定してください`);
      }
      redactions = m.redactions;
    }
    const blobs: PreparedBlob[] = [];
    const inputs = blobListOf(m.blobs, where);
    for (let j = 0; j < inputs.length; j++) {
      const b = inputs[j];
      const bw = `${where}.blobs[${j}]`;
      if (typeof b.blob_id === "string") {
        const lbl = typeof b.label === "string" && b.label.trim() ? b.label.trim() : `詳細${j + 1}`;
        if (charLength(lbl) > 200) throw invalid("invalid_label", `${bw}.label は 200 字までです`);
        blobs.push({ kind: "existing", id: b.blob_id, label: lbl });
        existingIds.add(b.blob_id);
      } else {
        blobs.push(await prepareNewBlob(b, j, bw));
      }
    }
    const resolved = resolveLocalRefs(rawBody, blobs, where);
    const { body, folded } = await foldLongBody(resolved, where);
    if (folded) blobs.push(folded);
    prepared.push({ seq: given[i], speaker, heading, body, redactions, blobs });
  }

  if (existingIds.size) {
    const { results } = await env.DB.prepare("SELECT id FROM blobs WHERE id IN (SELECT value FROM json_each(?))")
      .bind(JSON.stringify([...existingIds]))
      .all<{ id: string }>();
    const found = new Set(results.map((r) => r.id));
    const unknown = [...existingIds].filter((id) => !found.has(id));
    if (unknown.length) throw invalid("blob_not_found", "参照したブロブが見つかりません", { blob_ids: unknown });
  }

  const now = nowUtc();
  const stmts: D1PreparedStatement[] = [
    env.DB.prepare(
      `INSERT INTO confirmed_logs (label, range_from, range_to, version, registered_by, registered_at, note)
       VALUES (?1, ?2, ?3, (SELECT coalesce(max(version), 0) + 1 FROM confirmed_logs WHERE label = ?1), ?4, ?5, ?6)`,
    ).bind(label, range.from, range.to, agent.id, now, note),
  ];
  // 直前に入れた確定版の id。batch は一つのトランザクションなので、max(id) がそれを指す
  const CID = "(SELECT max(id) FROM confirmed_logs)";
  for (const m of prepared) {
    for (const b of m.blobs) if (b.kind === "new") stmts.push(blobInsert(env, b, agent, now));
    stmts.push(
      env.DB.prepare(
        `INSERT INTO confirmed_messages (confirmed_id, seq, speaker, heading, body, redactions) VALUES (${CID}, ?, ?, ?, ?, ?)`,
      ).bind(m.seq, m.speaker, m.heading, m.body, m.redactions),
    );
    m.blobs.forEach((b, position) => {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO confirmed_message_blobs (confirmed_id, seq, position, blob_id, label) VALUES (${CID}, ?, ?, ?, ?)`,
        ).bind(m.seq, position, b.id, b.label),
      );
    });
  }
  const results = await env.DB.batch(stmts);
  const confirmedId = Number(results[0].meta.last_row_id);
  const row = await env.DB.prepare("SELECT version FROM confirmed_logs WHERE id = ?")
    .bind(confirmedId)
    .first<{ version: number }>();
  return { confirmed_id: confirmedId, label, version: row?.version ?? 0, message_count: prepared.length };
}

// ---------------------------------------------------------------- read_confirmed

export interface ConfirmedSummary {
  confirmed_id: number;
  label: string;
  range: UtcRange;
  version: number;
  registered_by: string;
  registered_at: string;
  note?: string;
  message_count: number;
}

export interface ConfirmedListResult {
  confirmed: ConfirmedSummary[];
}

export interface ConfirmedReadResult extends ConfirmedSummary {
  latest_version: number;
  messages: MessageOut[];
  next_cursor: string;
  has_more: boolean;
}

interface ConfirmedLogRow {
  id: number;
  label: string;
  range_from: string;
  range_to: string;
  version: number;
  registered_by: string;
  registered_at: string;
  note: string | null;
  message_count: number;
}

function summary(r: ConfirmedLogRow): ConfirmedSummary {
  const s: ConfirmedSummary = {
    confirmed_id: r.id,
    label: r.label,
    range: { from: r.range_from, to: r.range_to },
    version: r.version,
    registered_by: r.registered_by,
    registered_at: r.registered_at,
    message_count: r.message_count,
  };
  if (r.note) s.note = r.note;
  return s;
}

const CONFIRMED_LOG_COLS = `cl.id, cl.label, cl.range_from, cl.range_to, cl.version, cl.registered_by, cl.registered_at, cl.note,
  (SELECT count(*) FROM confirmed_messages WHERE confirmed_id = cl.id) AS message_count`;

export async function listConfirmed(env: Env, limit = 100): Promise<ConfirmedListResult> {
  const { results } = await env.DB.prepare(`SELECT ${CONFIRMED_LOG_COLS} FROM confirmed_logs cl ORDER BY cl.id DESC LIMIT ?`)
    .bind(limit)
    .all<ConfirmedLogRow>();
  return { confirmed: results.map(summary) };
}

export async function readConfirmed(env: Env, input: unknown): Promise<ConfirmedListResult | ConfirmedReadResult> {
  const q = isObject(input) ? input : {};
  if (q.label === undefined || q.label === null || q.label === "") {
    return listConfirmed(env, limitOf(q.limit, 100, 500));
  }
  if (typeof q.label !== "string") throw invalid("invalid_label", "label は文字列で指定してください");
  const detail = detailOf(q.detail);
  const limit = limitOf(q.limit, 200, 500);
  const cursor = q.cursor === undefined || q.cursor === null || q.cursor === "" ? 0 : cursorOf(q.cursor, "cursor");
  let version: number | null = null;
  if (q.version !== undefined && q.version !== null && q.version !== "") {
    const v = typeof q.version === "string" ? Number(q.version) : q.version;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 1) throw invalid("invalid_version", "version は 1 以上の整数です");
    version = v;
  }
  const log = await env.DB.prepare(
    `SELECT ${CONFIRMED_LOG_COLS} FROM confirmed_logs cl WHERE cl.label = ? ${
      version === null ? "ORDER BY cl.version DESC LIMIT 1" : "AND cl.version = ?"
    }`,
  )
    .bind(...(version === null ? [q.label] : [q.label, version]))
    .first<ConfirmedLogRow>();
  if (!log) {
    throw new OtooriError("not_found", `確定版「${q.label}」${version ? `の第${version}版` : ""}はありません`, 404);
  }
  const latest = await env.DB.prepare("SELECT max(version) AS v FROM confirmed_logs WHERE label = ?")
    .bind(log.label)
    .first<{ v: number }>();

  const following =
    detail === "headings"
      ? `, (SELECT count(*) FROM confirmed_messages x WHERE x.confirmed_id = cm.confirmed_id AND x.seq >= cm.seq
            AND x.seq < coalesce((SELECT min(h.seq) FROM confirmed_messages h
                                   WHERE h.confirmed_id = cm.confirmed_id AND h.heading IS NOT NULL AND h.seq > cm.seq),
                                 9223372036854775807)) AS following_count`
      : "";
  const { results } = await env.DB.prepare(
    `SELECT cm.seq, cm.speaker, cm.heading, cm.body, cm.redactions, m.posted_by, m.received_at, m.occurred_at ${following}
       FROM confirmed_messages cm JOIN messages m ON m.seq = cm.seq
      WHERE cm.confirmed_id = ? AND cm.seq > ? ${detail === "headings" ? "AND cm.heading IS NOT NULL" : ""}
      ORDER BY cm.seq LIMIT ?`,
  )
    .bind(log.id, cursor, limit + 1)
    .all<MessageRow>();
  const hasMore = results.length > limit;
  const rows = results.slice(0, limit);

  const blobMap = new Map<number, BlobRef[]>();
  if (rows.length) {
    const { results: br } = await env.DB.prepare(
      `SELECT cb.seq, cb.blob_id, cb.label, b.content_type, b.bytes
         FROM confirmed_message_blobs cb JOIN blobs b ON b.id = cb.blob_id
        WHERE cb.confirmed_id = ? AND cb.seq IN (SELECT value FROM json_each(?))
        ORDER BY cb.seq, cb.position`,
    )
      .bind(log.id, JSON.stringify(rows.map((r) => r.seq)))
      .all<{ seq: number; blob_id: string; label: string; content_type: string; bytes: number }>();
    for (const r of br) {
      const l = blobMap.get(r.seq) ?? [];
      l.push({ blob_id: r.blob_id, label: r.label, content_type: r.content_type, bytes: r.bytes });
      blobMap.set(r.seq, l);
    }
  }

  return {
    ...summary(log),
    latest_version: latest?.v ?? log.version,
    messages: rows.map((r) => toOut(r, blobMap.get(r.seq) ?? [], detail)),
    next_cursor: String(rows.length ? rows[rows.length - 1].seq : cursor),
    has_more: hasMore,
  };
}
