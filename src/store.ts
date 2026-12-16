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
import { viewUrlTemplate } from "./viewpos";

export const MAX_MESSAGES_PER_APPEND = 100;
export const MAX_MESSAGES_PER_CONFIRM = 2000;
export const HEADING_MAX = 120;
export const VENUE_MAX = 80;
export const SOURCE_REF_MAX = 200;
/** その日の要点まとめの上限。確定版の一覧にもそのまま載せるので、短く保つ */
export const SUMMARY_MAX_CHARS = 8_000;
/** 全体メモリの上限 */
export const GLOBAL_MEMORY_MAX_CHARS = 100_000;
/** digest で返す本文冒頭の抜粋の長さ */
export const EXCERPT_CHARS = 140;
/**
 * 「話した時刻（なければ届いた時刻）」。閲覧ページの並び順、confirm の範囲、read の occurred_range はこれで決める。
 * migrations/0002 の索引 messages_time と同じ式にしておくこと
 */
export const TIME_EXPR = "coalesce(m.occurred_at, m.received_at)";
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

type Detail = "full" | "headings" | "digest";

function detailOf(v: unknown): Detail {
  if (v === undefined || v === null || v === "" || v === "full") return "full";
  if (v === "headings" || v === "digest") return v;
  throw invalid("invalid_detail", "detail は full・headings・digest のどれかにしてください");
}

function venueOf(v: unknown, where: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw invalid("invalid_venue", `${where} は文字列で指定してください`);
  const s = v.trim();
  if (!s) return null;
  if (charLength(s) > VENUE_MAX) throw invalid("invalid_venue", `${where} は ${VENUE_MAX} 字までです`, { length: charLength(s) });
  return s;
}

function sourceRefOf(v: unknown, where: string): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !v.trim() || charLength(v) > SOURCE_REF_MAX) {
    throw invalid("invalid_source_ref", `${where} は 1〜${SOURCE_REF_MAX} 字の文字列で指定してください`);
  }
  return v.trim();
}

function optionalTextOf(v: unknown, field: string, max: number): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string") throw invalid(`invalid_${field}`, `${field} は文字列で指定してください`);
  if (!v.trim()) return null;
  if (charLength(v) > max) {
    throw new OtooriError(`${field}_too_large`, `${field} が長すぎます（${max} 字まで）`, 413, { length: charLength(v) });
  }
  return v;
}

/** 本文の冒頭を、改行と連続する空白を詰めて n 字まで切り出す */
export function excerptOf(body: string, n = EXCERPT_CHARS): string {
  const flat = body.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length > n ? chars.slice(0, n).join("") + "…" : flat;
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
  venue?: string;
  speaker: string;
  heading?: string;
  body?: string;
  /** detail: digest の時だけ。本文冒頭の抜粋 */
  excerpt?: string;
  redactions?: number;
  following_count?: number;
  blobs: BlobRef[];
}

export interface MessageRow {
  seq: number;
  posted_by: string;
  received_at: string;
  occurred_at: string | null;
  venue?: string | null;
  speaker: string;
  heading: string | null;
  body: string;
  redactions?: number;
  following_count?: number;
}

export function toOut(row: MessageRow, blobs: BlobRef[], detail: Detail): MessageOut {
  const out: MessageOut = {
    seq: row.seq,
    posted_by: row.posted_by,
    received_at: row.received_at,
    speaker: row.speaker,
    blobs,
  };
  if (row.occurred_at) out.occurred_at = row.occurred_at;
  if (row.venue) out.venue = row.venue;
  if (row.heading) out.heading = row.heading;
  if (detail === "full") out.body = row.body;
  if (detail === "digest") out.excerpt = excerptOf(row.body);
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
  occurred_at: string;
  venue: string | null;
  source_ref: string | null;
  blobs: PreparedBlob[];
  folded: boolean;
}

export interface DuplicateRef {
  /** messages の何番目か */
  index: number;
  source_ref: string;
  /** すでに記録されている生ログの seq */
  seq: number;
}

export interface AppendResult {
  /** 新しく書いたメッセージの最初と最後の seq。全部が重複で一件も書かなかった時は null */
  first_seq: number | null;
  last_seq: number | null;
  received_at: string;
  /** 入力の順に、そのメッセージの seq（重複で書かなかったものは、すでにある seq） */
  seqs: number[];
  blob_ids: string[][];
  folded_bodies: number;
  /** source_ref が同じ投稿者の既存の投稿と重なったため、書かずに飛ばしたもの */
  duplicates: DuplicateRef[];
  replayed?: boolean;
}

async function prepareAppendMessage(m: unknown, i: number, defaultVenue: string | null): Promise<PreparedMessage> {
  const where = `messages[${i}]`;
  if (!isObject(m)) throw invalid("invalid_message", `${where} はオブジェクトで指定してください`);
  const speaker = speakerOf(m.speaker, where);
  const rawBody = bodyOf(m.body, where);
  const heading = headingOf(m.heading, where);
  // 話した時刻は必須（Issue #5）。並び順と日の区切りはこれで決まる
  if (m.occurred_at === undefined || m.occurred_at === null || m.occurred_at === "") {
    throw invalid("occurred_at_required", `${where}.occurred_at（話した時刻）がありません。タイムゾーン付きで指定してください`);
  }
  const occurred_at = toUtc(m.occurred_at, `${where}.occurred_at`);
  const venue = m.venue === undefined ? defaultVenue : venueOf(m.venue, `${where}.venue`);
  const source_ref = sourceRefOf(m.source_ref, `${where}.source_ref`);
  const blobs: PreparedBlob[] = [];
  const inputs = blobListOf(m.blobs, where);
  for (let j = 0; j < inputs.length; j++) {
    blobs.push(await prepareNewBlob(inputs[j], j, `${where}.blobs[${j}]`));
  }
  const resolved = resolveLocalRefs(rawBody, blobs, where);
  const { body, folded } = await foldLongBody(resolved, where);
  if (folded) blobs.push(folded);
  return { speaker, heading, body, occurred_at, venue, source_ref, blobs, folded: !!folded };
}

/** 同じ投稿者がすでに記録した source_ref を引く */
async function existingSourceRefs(env: Env, agentId: string, refs: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (!refs.length) return map;
  const { results } = await env.DB.prepare(
    "SELECT source_ref, seq FROM messages WHERE posted_by = ? AND source_ref IN (SELECT value FROM json_each(?))",
  )
    .bind(agentId, JSON.stringify(refs))
    .all<{ source_ref: string; seq: number }>();
  for (const r of results) map.set(r.source_ref, r.seq);
  return map;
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
    seqs: results.map((r) => r.seq),
    blob_ids: results.map((r) => (blobs.get(r.seq) ?? []).map((b) => b.blob_id)),
    folded_bodies: 0,
    duplicates: [],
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
  const defaultVenue = venueOf(input.venue, "venue");

  const prepared: PreparedMessage[] = [];
  for (let i = 0; i < list.length; i++) prepared.push(await prepareAppendMessage(list[i], i, defaultVenue));
  const refs = prepared.map((m) => m.source_ref).filter((r): r is string => r !== null);
  const dupInBatch = refs.filter((r, i) => refs.indexOf(r) !== i);
  if (dupInBatch.length) {
    throw invalid("duplicate_source_ref", "同じ source_ref が一つの append の中に二度あります", { source_refs: [...new Set(dupInBatch)] });
  }

  // 同時に同じ source_ref が送られて一意制約に当たった時は、もう一度だけ重複を引き直して書く
  for (let attempt = 0; ; attempt++) {
    try {
      return await writeAppend(env, agent, prepared, refs, idemKey);
    } catch (e) {
      if (!/UNIQUE/i.test(String(e))) throw e;
      if (idemKey) {
        const replay = await replayBatch(env, agent.id, idemKey);
        if (replay) return replay;
      }
      if (attempt >= 1 || !refs.length) throw e;
    }
  }
}

async function writeAppend(
  env: Env,
  agent: Agent,
  prepared: PreparedMessage[],
  refs: string[],
  idemKey: string | null,
): Promise<AppendResult> {
  const known = await existingSourceRefs(env, agent.id, refs);
  const duplicates: DuplicateRef[] = [];
  prepared.forEach((m, index) => {
    if (m.source_ref !== null && known.has(m.source_ref)) duplicates.push({ index, source_ref: m.source_ref, seq: known.get(m.source_ref)! });
  });
  const skip = new Set(duplicates.map((d) => d.index));
  const toWrite = prepared.filter((_, i) => !skip.has(i));

  const now = nowUtc();
  if (!toWrite.length) {
    // 全部がすでに記録済み。何も書かない（組も作らない）
    return {
      first_seq: null,
      last_seq: null,
      received_at: now,
      seqs: duplicates.map((d) => d.seq),
      blob_ids: prepared.map(() => []),
      folded_bodies: 0,
      duplicates,
    };
  }
  {
    const limit = Number(env.RATE_LIMIT_PER_HOUR ?? "600") || 600;
    const hourAgo = new Date(Date.parse(now) - 3600_000).toISOString();
    const recent = await env.DB.prepare("SELECT count(*) AS n FROM messages WHERE posted_by = ? AND received_at >= ?")
      .bind(agent.id, hourAgo)
      .first<{ n: number }>();
    if ((recent?.n ?? 0) + toWrite.length > limit) {
      throw new OtooriError("rate_limited", `1 時間あたりの投稿の上限（${limit} 件）を超えます。しばらく待ってから送ってください`, 429, {
        limit_per_hour: limit,
        recent: recent?.n ?? 0,
      });
    }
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
  const messageStmtIndex = new Map<number, number>();
  prepared.forEach((m, i) => {
    if (skip.has(i)) return;
    for (const b of m.blobs) if (b.kind === "new") stmts.push(blobInsert(env, b, agent, now));
    messageStmtIndex.set(i, stmts.length);
    stmts.push(
      env.DB.prepare(
        `INSERT INTO messages (posted_by, received_at, occurred_at, venue, source_ref, speaker, heading, body, batch_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).bind(agent.id, now, m.occurred_at, m.venue, m.source_ref, m.speaker, m.heading, m.body, batchId),
    );
    m.blobs.forEach((b, position) => {
      stmts.push(
        env.DB.prepare(
          `INSERT INTO message_blobs (seq, position, blob_id, label)
           VALUES ((SELECT max(seq) FROM messages WHERE batch_id = ?), ?, ?, ?)`,
        ).bind(batchId, position, b.id, b.label),
      );
    });
  });
  stmts.push(
    env.DB.prepare(
      `UPDATE batches SET first_seq = (SELECT min(seq) FROM messages WHERE batch_id = ?1),
                          last_seq  = (SELECT max(seq) FROM messages WHERE batch_id = ?1)
        WHERE id = ?1`,
    ).bind(batchId),
  );

  // D1 の batch は一つのトランザクションとして反映される。途中で失敗したら何も残らない
  const results = await env.DB.batch(stmts);
  const seqs = prepared.map((_, i) => {
    const at = messageStmtIndex.get(i);
    return at === undefined ? duplicates.find((d) => d.index === i)!.seq : Number(results[at].meta.last_row_id);
  });
  const written = prepared.map((_, i) => i).filter((i) => !skip.has(i));
  return {
    first_seq: written.length ? seqs[written[0]] : null,
    last_seq: written.length ? seqs[written[written.length - 1]] : null,
    received_at: now,
    seqs,
    blob_ids: prepared.map((m, i) => (skip.has(i) ? [] : m.blobs.map((b) => b.id))),
    folded_bodies: toWrite.filter((m) => m.folded).length,
    duplicates,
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
  const hasOccurred = q.occurred_range !== undefined && q.occurred_range !== null;
  const sinceMine = boolOf(q.since_my_last_post, "since_my_last_post");
  if (hasRange && sinceMine) {
    throw invalid("conflicting_modes", "range と since_my_last_post は同時に使えません。since はどちらとも組み合わせられます");
  }
  const detail = detailOf(q.detail);
  const excludeSelf = boolOf(q.exclude_self, "exclude_self");
  const latestMode = !hasSince && !hasRange && !hasOccurred && !sinceMine;
  const limit = limitOf(q.limit, latestMode ? 50 : 100, 500);
  const range: UtcRange | null = hasRange ? toRange(q.range) : null;
  const occurred: UtcRange | null = hasOccurred ? toRange(q.occurred_range, "occurred_range") : null;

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
  // following_count の数え方も、同じ範囲の中に絞る
  const rangeConds: string[] = [];
  if (range) {
    rangeConds.push("m.received_at >= ?from", "m.received_at < ?to");
    params.from = range.from;
    params.to = range.to;
  }
  if (occurred) {
    rangeConds.push(`${TIME_EXPR} >= ?ofrom`, `${TIME_EXPR} < ?oto`);
    params.ofrom = occurred.from;
    params.oto = occurred.to;
  }
  conds.push(...rangeConds);
  const rangeCond = rangeConds.map((c) => `AND ${c.replace(/\bm\./g, "x.")}`).join(" ");
  if (excludeSelf || sinceMine) {
    conds.push("m.posted_by <> ?me");
    params.me = agent.id;
  }
  if (detail === "headings") conds.push("m.heading IS NOT NULL");

  const cols = `m.seq, m.posted_by, m.received_at, m.occurred_at, m.venue, m.speaker, m.heading, m.body${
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
  } else if (rangeConds.length) {
    // 範囲で絞った時は、範囲の中の最後の seq（続きを since で読むと、その範囲の新着だけが来る）
    const p: Record<string, unknown> = { ...params, lower: lowerBound };
    delete p.limit;
    delete p.me;
    const row = await bindNamed(
      env,
      `SELECT coalesce(max(m.seq), ?lower) AS s FROM messages m WHERE m.seq <= ?head AND m.seq > ?lower AND ${rangeConds.join(" AND ")}`,
      p,
    ).first<{ s: number }>();
    next = row?.s ?? lowerBound;
  } else {
    next = Math.max(head, lowerBound);
  }

  let labels: string[] = [];
  if (occurred) labels = await confirmedLabelsOverlapping(env, occurred.from, occurred.to);
  else if (range) labels = await confirmedLabelsOverlapping(env, range.from, range.to);
  else if (rows.length) {
    // 確定版の範囲は話した時刻（なければ届いた時刻）で切るので、返したメッセージのその時刻で照らす
    const times = rows.map((r) => r.occurred_at ?? r.received_at).sort();
    labels = await confirmedLabelsOverlapping(env, times[0], new Date(Date.parse(times[times.length - 1]) + 1).toISOString());
  }

  return {
    messages,
    next_cursor: String(next),
    has_more: hasMore,
    head_cursor: String(head),
    confirmed_labels_in_range: labels,
  };
}

// ---------------------------------------------------------------- peek

export interface PeekResult {
  head_seq: number;
  /** has_new を判断した基準の seq（since を省いた時は、自分の最後の投稿の seq） */
  since: number;
  /** since より後に、自分以外の投稿があるか */
  has_new: boolean;
  new_count: number;
  by_agent: { posted_by: string; last_seq: number; last_received_at: string }[];
  by_venue: { venue: string; last_seq: number; last_time: string }[];
  latest_confirmed: { label: string; version: number; registered_at: string } | null;
  /** 閲覧ページでその投稿の位置を開く URL の形。{seq} に seq を入れる（著者に「ここ」を示す時に使う） */
  view_url_template: string;
}

/** 本文を返さずに、板の今の様子だけを返す（Issue #2 の peek）。読む側の便宜で、読み方を縛らない */
export async function peek(env: Env, agent: Agent, input: unknown): Promise<PeekResult> {
  const q = isObject(input) ? input : {};
  const head = await headSeq(env);
  let since: number;
  if (q.since !== undefined && q.since !== null && q.since !== "") since = cursorOf(q.since, "since");
  else {
    const row = await env.DB.prepare("SELECT coalesce(max(seq), 0) AS s FROM messages WHERE posted_by = ?")
      .bind(agent.id)
      .first<{ s: number }>();
    since = row?.s ?? 0;
  }
  const [count, byAgent, byVenue, latest] = await env.DB.batch([
    env.DB.prepare("SELECT count(*) AS n FROM messages WHERE seq > ? AND seq <= ? AND posted_by <> ?").bind(since, head, agent.id),
    env.DB.prepare(
      "SELECT posted_by, max(seq) AS last_seq, max(received_at) AS last_received_at FROM messages GROUP BY posted_by ORDER BY last_seq DESC",
    ),
    env.DB.prepare(
      `SELECT m.venue AS venue, max(m.seq) AS last_seq, max(${TIME_EXPR}) AS last_time
         FROM messages m WHERE m.venue IS NOT NULL GROUP BY m.venue ORDER BY last_seq DESC`,
    ),
    env.DB.prepare("SELECT label, version, registered_at FROM confirmed_logs ORDER BY id DESC LIMIT 1"),
  ]);
  const n = (count.results[0] as { n: number } | undefined)?.n ?? 0;
  return {
    head_seq: head,
    since,
    has_new: n > 0,
    new_count: n,
    by_agent: byAgent.results as PeekResult["by_agent"],
    by_venue: byVenue.results as PeekResult["by_venue"],
    latest_confirmed: (latest.results[0] as PeekResult["latest_confirmed"]) ?? null,
    view_url_template: viewUrlTemplate(env),
  };
}

// ---------------------------------------------------------------- peek-min

export interface PeekMinResult {
  head_seq: number;
  /** since より後に、自分以外の投稿があるか */
  has_new: boolean;
  /** since より後の、自分以外の投稿の数 */
  new_count: number;
}

/**
 * peek の最小版（案1「賢い poll」の見張り用）。返すのは {head_seq, has_new, new_count} だけ。
 * 「自分」の判定は、peek スコープのトークンでは for_agent（無ければトークン自身）、
 * 本体トークンではトークン自身。since を省いた時は、自分の最後の投稿の seq を基準にする（peek と同じ）。
 */
export async function peekMin(env: Env, agent: Agent, input: unknown): Promise<PeekMinResult> {
  const q = isObject(input) ? input : {};
  const selfId = agent.scope === "peek" ? (agent.for_agent ?? agent.id) : agent.id;
  const head = await headSeq(env);
  let since: number;
  if (q.since !== undefined && q.since !== null && q.since !== "") since = cursorOf(q.since, "since");
  else {
    const row = await env.DB.prepare("SELECT coalesce(max(seq), 0) AS s FROM messages WHERE posted_by = ?")
      .bind(selfId)
      .first<{ s: number }>();
    since = row?.s ?? 0;
  }
  const row = await env.DB.prepare("SELECT count(*) AS n FROM messages WHERE seq > ? AND seq <= ? AND posted_by <> ?")
    .bind(since, head, selfId)
    .first<{ n: number }>();
  const n = row?.n ?? 0;
  return { head_seq: head, has_new: n > 0, new_count: n };
}

// ---------------------------------------------------------------- search

export const SEARCH_MAX_TERMS = 8;

export interface SearchMatch {
  seq: number;
  posted_by: string;
  received_at: string;
  occurred_at?: string;
  venue?: string;
  speaker: string;
  heading?: string;
  /** 最初に見つかった語のまわりの抜粋 */
  snippet: string;
  /** 最初の語が見つかった場所 */
  matched_in: "heading" | "body" | "blob";
  /** scope: confirmed の時だけ */
  label?: string;
  version?: number;
}

export interface SearchResult {
  matches: SearchMatch[];
  has_more: boolean;
  /** 続きを探す時に before に渡す seq */
  next_before?: string;
}

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (c) => "\\" + c);

/** 本文・見出し・テキストのブロブ（畳まれた本文の続きを含む）を、語の部分一致で探す */
function snippetOf(doc: { heading: string | null; body: string; blobText: string | null }, terms: string[]): { snippet: string; matched_in: SearchMatch["matched_in"] } {
  const parts: [SearchMatch["matched_in"], string][] = [
    ["heading", doc.heading ?? ""],
    ["body", doc.body],
    ["blob", doc.blobText ?? ""],
  ];
  for (const term of terms) {
    const t = term.toLowerCase();
    for (const [where, text] of parts) {
      const at = text.toLowerCase().indexOf(t);
      if (at < 0) continue;
      const chars = Array.from(text);
      // indexOf は UTF-16 の位置なので、文字の位置に直す
      const charAt = Array.from(text.slice(0, at)).length;
      const from = Math.max(0, charAt - 60);
      const to = Math.min(chars.length, charAt + Array.from(term).length + 80);
      const snippet = (from > 0 ? "…" : "") + chars.slice(from, to).join("").replace(/\s+/g, " ").trim() + (to < chars.length ? "…" : "");
      return { snippet, matched_in: where };
    }
  }
  return { snippet: excerptOf(doc.body), matched_in: "body" };
}

/**
 * エージェント向けの全文検索（Issue #2・SPEC 追記40）。MCP と素の HTTP にだけ置き、閲覧ページには置かない。
 * 語は空白で区切り、すべてを含むものを新しい順に返す。英字の大小は区別しない。
 */
export async function search(env: Env, _agent: Agent, input: unknown): Promise<SearchResult> {
  const q = isObject(input) ? input : {};
  if (typeof q.query !== "string" || !q.query.trim() || charLength(q.query) > 200) {
    throw invalid("invalid_query", "query は 1〜200 字の文字列で指定してください");
  }
  const terms = [...new Set(q.query.trim().split(/\s+/))];
  if (terms.length > SEARCH_MAX_TERMS) throw invalid("invalid_query", `語は ${SEARCH_MAX_TERMS} 個までです`);
  const scope = q.scope === undefined || q.scope === null || q.scope === "" ? "raw" : q.scope;
  if (scope !== "raw" && scope !== "confirmed") throw invalid("invalid_scope", "scope は raw か confirmed にしてください");
  const limit = limitOf(q.limit, 20, 100);
  const before = q.before === undefined || q.before === null || q.before === "" ? null : cursorOf(q.before, "before");
  const occurred = q.occurred_range === undefined || q.occurred_range === null ? null : toRange(q.occurred_range, "occurred_range");

  const params: Record<string, unknown> = {};
  const conds: string[] = [];
  if (before !== null) {
    conds.push("x.seq < ?before");
    params.before = before;
  }
  if (occurred) {
    conds.push("coalesce(x.occurred_at, x.received_at) >= ?ofrom", "coalesce(x.occurred_at, x.received_at) < ?oto");
    params.ofrom = occurred.from;
    params.oto = occurred.to;
  }
  terms.forEach((t, i) => {
    const name = `t${String.fromCharCode(97 + i)}`;
    conds.push(`x.doc LIKE ?${name} ESCAPE '\\'`);
    params[name] = `%${likeEscape(t)}%`;
  });
  params.limit = limit + 1;

  const TEXT_BLOB = "(b.content_type LIKE 'text/%' OR b.content_type = 'application/json')";
  let inner: string;
  if (scope === "raw") {
    inner = `SELECT m.seq, m.posted_by, m.received_at, m.occurred_at, m.venue, m.speaker, m.heading, m.body,
        NULL AS label, NULL AS version,
        (SELECT group_concat(CAST(b.data AS TEXT), char(10)) FROM message_blobs mb JOIN blobs b ON b.id = mb.blob_id
          WHERE mb.seq = m.seq AND ${TEXT_BLOB}) AS blob_text
      FROM messages m`;
  } else {
    // 各ラベルの最新版だけを探す
    inner = `SELECT cm.seq, m.posted_by, m.received_at, m.occurred_at, m.venue, cm.speaker, cm.heading, cm.body,
        cl.label AS label, cl.version AS version,
        (SELECT group_concat(CAST(b.data AS TEXT), char(10)) FROM confirmed_message_blobs cb JOIN blobs b ON b.id = cb.blob_id
          WHERE cb.confirmed_id = cm.confirmed_id AND cb.seq = cm.seq AND ${TEXT_BLOB}) AS blob_text
      FROM confirmed_messages cm
      JOIN confirmed_logs cl ON cl.id = cm.confirmed_id
      JOIN messages m ON m.seq = cm.seq
      WHERE cl.version = (SELECT max(version) FROM confirmed_logs l2 WHERE l2.label = cl.label)`;
  }
  const sql = `SELECT * FROM (SELECT y.*, coalesce(y.heading, '') || char(10) || y.body || char(10) || coalesce(y.blob_text, '') AS doc
      FROM (${inner}) y) x
    ${conds.length ? `WHERE ${conds.join(" AND ")}` : ""}
    ORDER BY x.seq DESC LIMIT ?limit`;
  const { results } = await bindNamed(env, sql, params).all<
    MessageRow & { label: string | null; version: number | null; blob_text: string | null }
  >();
  const hasMore = results.length > limit;
  const rows = results.slice(0, limit);
  const matches = rows.map((r) => {
    const { snippet, matched_in } = snippetOf({ heading: r.heading, body: r.body, blobText: r.blob_text }, terms);
    const m: SearchMatch = { seq: r.seq, posted_by: r.posted_by, received_at: r.received_at, speaker: r.speaker, snippet, matched_in };
    if (r.occurred_at) m.occurred_at = r.occurred_at;
    if (r.venue) m.venue = r.venue;
    if (r.heading) m.heading = r.heading;
    if (r.label !== null) m.label = r.label;
    if (r.version !== null) m.version = r.version;
    return m;
  });
  const out: SearchResult = { matches, has_more: hasMore };
  if (hasMore) out.next_before = String(rows[rows.length - 1].seq);
  return out;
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
  /** 確定した時点の板全体の最新 seq。これより大きい seq がこの範囲に現れたら、確定後に届いた分 */
  head_seq: number;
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
  const summaryText = optionalTextOf(input.summary, "summary", SUMMARY_MAX_CHARS);
  const globalMemory = optionalTextOf(input.global_memory, "global_memory", GLOBAL_MEMORY_MAX_CHARS);
  const list = input.messages;
  if (!Array.isArray(list)) throw invalid("messages_required", "messages を配列で指定してください");
  if (list.length > MAX_MESSAGES_PER_CONFIRM) {
    throw invalid("too_many_messages", `1 回の confirm は ${MAX_MESSAGES_PER_CONFIRM} 件までです`, { count: list.length });
  }

  // 範囲内の生ログと一対一に対応しているか（仕様書 4.4 節）。範囲は話した時刻（なければ届いた時刻）で切る。
  // 照らすのは今の head までの分で、その head を確定版に記録する（後から届いた分を見分けるため）
  const head = await headSeq(env);
  const { results: rawRows } = await env.DB.prepare(
    `SELECT m.seq FROM messages m WHERE m.seq <= ? AND ${TIME_EXPR} >= ? AND ${TIME_EXPR} < ? ORDER BY m.seq`,
  )
    .bind(head, range.from, range.to)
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
      `INSERT INTO confirmed_logs (label, range_from, range_to, version, registered_by, registered_at, note, head_seq, summary, global_memory)
       VALUES (?1, ?2, ?3, (SELECT coalesce(max(version), 0) + 1 FROM confirmed_logs WHERE label = ?1), ?4, ?5, ?6, ?7, ?8, ?9)`,
    ).bind(label, range.from, range.to, agent.id, now, note, head, summaryText, globalMemory),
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
  return { confirmed_id: confirmedId, label, version: row?.version ?? 0, message_count: prepared.length, head_seq: head };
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
  /** その日の要点まとめ（Markdown） */
  summary?: string;
  has_global_memory: boolean;
  /** 確定した時点の head の seq（第3版より前の確定版にはない） */
  head_seq?: number;
  /** 確定後に、この範囲の話した時刻で届いた投稿の数（head_seq がある時だけ） */
  late_count?: number;
}

export interface GlobalMemoryRef {
  confirmed_id: number;
  label: string;
  version: number;
  range: UtcRange;
  registered_at: string;
}

export interface ConfirmedListResult {
  confirmed: ConfirmedSummary[];
  /** 今の全体メモリが載っている確定版（範囲の終わりが一番新しいもの）。本文は、その版を読むと global_memory に入っている */
  current_global_memory: GlobalMemoryRef | null;
}

export interface ConfirmedReadResult extends ConfirmedSummary {
  latest_version: number;
  global_memory?: string;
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
  summary: string | null;
  has_global_memory: number;
  head_seq: number | null;
  late_count: number | null;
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
    has_global_memory: !!r.has_global_memory,
  };
  if (r.note) s.note = r.note;
  if (r.summary) s.summary = r.summary;
  if (r.head_seq !== null && r.head_seq !== undefined) {
    s.head_seq = r.head_seq;
    s.late_count = r.late_count ?? 0;
  }
  return s;
}

const CONFIRMED_LOG_COLS = `cl.id, cl.label, cl.range_from, cl.range_to, cl.version, cl.registered_by, cl.registered_at, cl.note,
  (SELECT count(*) FROM confirmed_messages WHERE confirmed_id = cl.id) AS message_count,
  cl.summary, (cl.global_memory IS NOT NULL) AS has_global_memory, cl.head_seq,
  (SELECT count(*) FROM messages m WHERE cl.head_seq IS NOT NULL AND m.seq > cl.head_seq
      AND ${TIME_EXPR} >= cl.range_from AND ${TIME_EXPR} < cl.range_to) AS late_count`;

/** 今の全体メモリ：全体メモリを持つ確定版のうち、範囲の終わりが一番新しいもの（同じなら後から登録した方） */
export async function currentGlobalMemory(env: Env): Promise<(GlobalMemoryRef & { global_memory: string }) | null> {
  const r = await env.DB.prepare(
    `SELECT id, label, version, range_from, range_to, registered_at, global_memory FROM confirmed_logs
      WHERE global_memory IS NOT NULL ORDER BY range_to DESC, id DESC LIMIT 1`,
  ).first<{ id: number; label: string; version: number; range_from: string; range_to: string; registered_at: string; global_memory: string }>();
  if (!r) return null;
  return {
    confirmed_id: r.id,
    label: r.label,
    version: r.version,
    range: { from: r.range_from, to: r.range_to },
    registered_at: r.registered_at,
    global_memory: r.global_memory,
  };
}

export async function listConfirmed(env: Env, limit = 100): Promise<ConfirmedListResult> {
  const { results } = await env.DB.prepare(`SELECT ${CONFIRMED_LOG_COLS} FROM confirmed_logs cl ORDER BY cl.id DESC LIMIT ?`)
    .bind(limit)
    .all<ConfirmedLogRow>();
  const current = await currentGlobalMemory(env);
  let ref: GlobalMemoryRef | null = null;
  if (current) {
    const { global_memory: _text, ...rest } = current;
    ref = rest;
  }
  return { confirmed: results.map(summary), current_global_memory: ref };
}

export async function readConfirmed(env: Env, input: unknown): Promise<ConfirmedListResult | ConfirmedReadResult> {
  const q = isObject(input) ? input : {};
  if (q.label === undefined || q.label === null || q.label === "") {
    return listConfirmed(env, limitOf(q.limit, 100, 500));
  }
  if (typeof q.label !== "string") throw invalid("invalid_label", "label は文字列で指定してください");
  // meta：要点まとめと全体メモリを含む見出し情報だけを返し、メッセージは返さない
  const metaOnly = q.detail === "meta";
  const detail = metaOnly ? "full" : detailOf(q.detail);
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
  const gm = await env.DB.prepare("SELECT global_memory FROM confirmed_logs WHERE id = ?")
    .bind(log.id)
    .first<{ global_memory: string | null }>();
  const header: Omit<ConfirmedReadResult, "messages" | "next_cursor" | "has_more"> = {
    ...summary(log),
    latest_version: latest?.v ?? log.version,
  };
  if (gm?.global_memory) header.global_memory = gm.global_memory;
  if (metaOnly) return { ...header, messages: [], next_cursor: String(cursor), has_more: false };

  const following =
    detail === "headings"
      ? `, (SELECT count(*) FROM confirmed_messages x WHERE x.confirmed_id = cm.confirmed_id AND x.seq >= cm.seq
            AND x.seq < coalesce((SELECT min(h.seq) FROM confirmed_messages h
                                   WHERE h.confirmed_id = cm.confirmed_id AND h.heading IS NOT NULL AND h.seq > cm.seq),
                                 9223372036854775807)) AS following_count`
      : "";
  const { results } = await env.DB.prepare(
    `SELECT cm.seq, cm.speaker, cm.heading, cm.body, cm.redactions, m.posted_by, m.received_at, m.occurred_at, m.venue ${following}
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
    ...header,
    messages: rows.map((r) => toOut(r, blobMap.get(r.seq) ?? [], detail)),
    next_cursor: String(rows.length ? rows[rows.length - 1].seq : cursor),
    has_more: hasMore,
  };
}
