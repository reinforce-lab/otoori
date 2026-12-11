// 5 つのツールの定義。MCP の tools/list はこれをそのまま返し、素の HTTP も同じ関数を呼ぶ。
import { IMAGE_TYPES, TEXT_TYPES } from "./blobs";
import type { Agent, Env } from "./env";
import { append, confirm, read, readBlob, readConfirmed } from "./store";

const utcTime = {
  type: "string",
  description: "タイムゾーン付きの ISO 8601 の時刻（例：2026-12-11T06:41:07Z、2026-12-11T15:41:07+09:00）。オフセットがないと弾く",
};

const range = {
  type: "object",
  description: "UTC の時刻範囲。from 以上 to 未満。サーバーは「一日」を知らないので、日付の換算は呼ぶ側で行う",
  properties: { from: utcTime, to: utcTime },
  required: ["from", "to"],
  additionalProperties: false,
};

const newBlob = {
  type: "object",
  description:
    "新しく上げるブロブ。テキストは text、画像は data_base64 で送る。テキストは 512KB、画像は 256KB まで（デコード後）。SVG は不可",
  properties: {
    label: { type: "string", description: "表示用の名前（例：議論の詳細）" },
    content_type: { type: "string", enum: [...TEXT_TYPES, ...IMAGE_TYPES] },
    text: { type: "string" },
    data_base64: { type: "string" },
  },
  required: ["content_type"],
};

const speaker = {
  type: "string",
  enum: ["human", "agent", "other"],
  description: "human＝著者 / agent＝送っているエージェント自身 / other＝それ以外",
};

const heading = {
  type: "string",
  description: "任意。話題の節目にあたるメッセージにだけ付ける見出し（1〜120 字）",
};

const body = {
  type: "string",
  description:
    "Markdown の本文。そのメッセージの n 番目のブロブは blob:#n で参照できる（例：![図](blob:#0)）。2,000 字を超えた分はサーバーがブロブに畳む",
};

const detail = {
  type: "string",
  enum: ["full", "headings"],
  description: "full：本文まで返す / headings：ヘディング付きのメッセージだけを、本文なしで返す（following_count 付き）",
};

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, unknown>;
  run: (env: Env, agent: Agent, args: unknown) => Promise<unknown>;
}

export const TOOLS: ToolDef[] = [
  {
    name: "append",
    title: "会話を追記する",
    description:
      "著者との会話が一つ区切れたら、その分のメッセージをまとめて追記する（1〜100 件）。posted_by はトークンからサーバーが決める。話題の節目にあたるメッセージにだけ heading を付け、長い詳細や画像はブロブにする。",
    inputSchema: {
      type: "object",
      properties: {
        messages: {
          type: "array",
          minItems: 1,
          maxItems: 100,
          items: {
            type: "object",
            properties: {
              speaker,
              body,
              heading,
              occurred_at: { ...utcTime, description: "任意。発話が実際にあった時刻。" + utcTime.description },
              blobs: { type: "array", maxItems: 10, items: newBlob },
            },
            required: ["speaker", "body"],
          },
        },
        idempotency_key: {
          type: "string",
          description: "任意。同じキーで再送しても二重に書かれない（最初の結果が返る）",
        },
      },
      required: ["messages"],
    },
    annotations: { title: "会話を追記する", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: append,
  },
  {
    name: "read",
    title: "流れを読む",
    description:
      "生ログを読む。since（カーソル）、range（UTC 範囲）、since_my_last_post（自分の最後の投稿より後に他者が書いた分）のどれかで指定する。since は range・since_my_last_post と組み合わせて続きを読むのにも使う。何も指定しなければ最新の 50 件。まず detail: headings で流れを掴み、必要な区間だけ full で読むとよい。",
    inputSchema: {
      type: "object",
      properties: {
        since: { type: "string", description: "このカーソル（seq）より後を読む" },
        range,
        since_my_last_post: { type: "boolean", description: "自分の最後の投稿より後に、他者が書いた分を読む" },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "既定 100（何も指定しない時は 50）" },
        detail,
        exclude_self: { type: "boolean", description: "自分の投稿を除く" },
      },
    },
    annotations: { title: "流れを読む", readOnlyHint: true, openWorldHint: false },
    run: read,
  },
  {
    name: "read_blob",
    title: "ブロブを読む",
    description: "ブロブを 1 つ取り出す。テキストは text、画像は data_base64 で返す。",
    inputSchema: {
      type: "object",
      properties: { blob_id: { type: "string", description: "例：b_7f3k2m9qa2xz" } },
      required: ["blob_id"],
    },
    annotations: { title: "ブロブを読む", readOnlyHint: true, openWorldHint: false },
    run: (env, _agent, args) => readBlob(env, args),
  },
  {
    name: "confirm",
    title: "確定版を登録する",
    description:
      "UTC 範囲の確定版（整形・マスク・ヘディング整理済み）を、ラベル付きで登録する。messages は範囲内の生ログと一対一（すべての seq を一度ずつ、昇順）でなければならず、ずれていれば seq_mismatch で足りない seq と余分な seq を返す。公開に適さない発話は消さず、本文を置換文に差し替える。同じラベルで登録し直すと新しい版になり、古い版も残る。",
    inputSchema: {
      type: "object",
      properties: {
        label: { type: "string", description: "1〜64 字。例：2026-12-11。サーバーは解釈しない" },
        range,
        messages: {
          type: "array",
          items: {
            type: "object",
            properties: {
              seq: { type: ["integer", "string"], description: "対応する生ログの seq" },
              speaker,
              heading: { ...heading, description: "確定時に整理し直したヘディング（付ける・外す・言い直す）" },
              body,
              redactions: { type: "integer", minimum: 0, description: "この発話で差し替えた箇所の数" },
              blobs: {
                type: "array",
                maxItems: 10,
                items: {
                  anyOf: [
                    {
                      type: "object",
                      description: "生ログのブロブをそのまま参照する",
                      properties: { blob_id: { type: "string" }, label: { type: "string" } },
                      required: ["blob_id"],
                    },
                    newBlob,
                  ],
                },
              },
            },
            required: ["seq", "speaker", "body"],
          },
        },
        note: { type: "string", description: "任意。確定処理のメモ" },
      },
      required: ["label", "range", "messages"],
    },
    annotations: { title: "確定版を登録する", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    run: (env, agent, args) => confirm(env, agent, args),
  },
  {
    name: "read_confirmed",
    title: "確定版を読む",
    description:
      "確定版を読む。label を省くと確定版の一覧（ラベル、範囲、版、登録者、登録時刻）を新しい順に返す。version を省くと最新版。",
    inputSchema: {
      type: "object",
      properties: {
        label: { type: "string" },
        version: { type: "integer", minimum: 1 },
        cursor: { type: "string", description: "この seq より後を読む（既定 0）" },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "既定 200（一覧は 100）" },
        detail,
      },
    },
    annotations: { title: "確定版を読む", readOnlyHint: true, openWorldHint: false },
    run: (env, _agent, args) => readConfirmed(env, args),
  },
];

export const toolByName = (name: string) => TOOLS.find((t) => t.name === name);
