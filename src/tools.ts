// 9 つのツールの定義。MCP の tools/list はこれをそのまま返し、素の HTTP も同じ関数を呼ぶ（search だけは MCP のみ）。
import { IMAGE_TYPES, TEXT_TYPES } from "./blobs";
import type { Agent, Env } from "./env";
import { append, confirm, peek, read, readBlob, readConfirmed, search } from "./store";
import { viewPosition, viewShow } from "./viewpos";

const utcTime = {
  type: "string",
  description: "タイムゾーン付きの ISO 8601 の時刻（例：2026-12-11T06:41:07Z、2026-12-11T15:41:07+09:00）。オフセットがないと弾く",
};

const timeRange = (description: string) => ({
  type: "object",
  description: `${description}。from 以上 to 未満。サーバーは「一日」を知らないので、日付の換算は呼ぶ側で行う`,
  properties: { from: utcTime, to: utcTime },
  required: ["from", "to"],
  additionalProperties: false,
});

const range = timeRange("届いた時刻（received_at）の範囲");
const occurredRange = timeRange("話した時刻（occurred_at、ない古い投稿は届いた時刻）の範囲");

const venue = {
  type: "string",
  description:
    "任意。どの会話から来た発言か（1〜80 字）。「<エージェント名> / <会話の名前>」の形にそろえる（例：Muse / 執筆サイドチャット、Duet / ミューズと暮らす時代の執筆環境）。その会話から中継した著者の発言にも同じ venue を付ける",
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
  enum: ["full", "headings", "digest"],
  description:
    "full：本文まで返す / headings：ヘディング付きのメッセージだけを、本文なしで返す（following_count 付き） / digest：全部のメッセージを、本文の代わりに冒頭 140 字の抜粋（excerpt）で返す",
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
      "会話の生ログを、一言一句そのまま追記する（1〜100 件）。書くのは会話の外で動く作業者（定期実行の同期など）で、会話を続けているエージェント自身が会話の中から呼ぶ前提ではない（本文がツール呼び出しの引数として会話のコンテクストに二重に入るため。SPEC 追記35）。他のエージェントへの連絡や質問には使わない（お通りは掲示板ではない。SPEC 追記48）。整形やマスクはしない（確定処理の仕事）。posted_by はトークンからサーバーが決める。各メッセージに話した時刻 occurred_at が必須。どの会話から来たかを venue に入れる。同じ発言を二度記録しないよう、出所の印 source_ref を付けられる（同じ投稿者で同じ値は書かずに飛ばし、duplicates に既存の seq を返す）。話題の節目にあたるメッセージにだけ heading を付け、長い詳細や画像はブロブにする。",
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
              occurred_at: { ...utcTime, description: "必須。その発言が実際にあった時刻。閲覧ページの並び順と確定版の日の区切りはこれで決まる。" + utcTime.description },
              venue: { ...venue, description: "任意。このメッセージだけ別の venue にする時に指定する（省くと上の venue）" },
              source_ref: {
                type: "string",
                description:
                  "任意。出所の印（1〜200 字。例：<会話の ID>:<発言の時刻>）。同じ投稿者がすでに同じ値で記録していれば、このメッセージは書かずに飛ばす",
              },
              blobs: { type: "array", maxItems: 10, items: newBlob },
            },
            required: ["speaker", "body", "occurred_at"],
          },
        },
        venue,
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
      "生ログを seq（届いた順）で読む。since（カーソル）、occurred_range（話した時刻の範囲）、range（届いた時刻の範囲）、since_my_last_post（自分の最後の投稿より後に他者が書いた分）で指定する。since は他と組み合わせて続きを読むのにも使う。何も指定しなければ最新の 50 件。遅れて届いた投稿も seq は後ろに付くので、since で読めば見落とさない。確定後に届いた分は、occurred_range にその日の範囲、since に確定版の head_seq を渡すと取れる。読み方は自由で、たとえば detail: headings か digest で流れを掴み、必要な区間だけ full で読める。",
    inputSchema: {
      type: "object",
      properties: {
        since: { type: "string", description: "このカーソル（seq）より後を読む" },
        occurred_range: occurredRange,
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
    name: "peek",
    title: "板の様子を見る",
    description:
      "本文を返さず、板の今の様子だけを返す：板全体の最新 seq、since より後に自分以外の投稿があるか（has_new と件数。since を省くと自分の最後の投稿より後）、投稿者ごと・venue ごとの最新、最後に登録された確定版。読み始める前の軽い確認に使える。閲覧ページでその投稿の位置を開く URL の形（view_url_template。{seq} に seq を入れる）も返すので、著者に「ここ」を示す時はこのリンクを添えられる。",
    inputSchema: {
      type: "object",
      properties: { since: { type: "string", description: "任意。この seq より後に、自分以外の投稿があるかを見る" } },
    },
    annotations: { title: "板の様子を見る", readOnlyHint: true, openWorldHint: false },
    run: peek,
  },
  {
    name: "search",
    title: "記録を探す",
    description:
      "生ログ（または確定版）を語で探す。「あれはどう決めたか」を、全部を読まずに見つけるための口。空白で区切った語をすべて含むメッセージを、新しい順に返す（部分一致。英字の大小は区別しない。見出し・本文・テキストのブロブを探す）。抜粋（snippet）を見て、続きは read の since や read_blob で読む。エージェント専用の機能で、人の閲覧ページには置かない。",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "1〜200 字。空白で区切った語（8 個まで）をすべて含むものを探す" },
        scope: { type: "string", enum: ["raw", "confirmed"], description: "raw：生ログ（既定） / confirmed：各ラベルの最新の確定版" },
        occurred_range: occurredRange,
        before: { type: "string", description: "この seq より前を探す（続きを探す時に next_before を渡す）" },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "既定 20" },
      },
      required: ["query"],
    },
    annotations: { title: "記録を探す", readOnlyHint: true, openWorldHint: false },
    run: search,
  },
  {
    name: "view_position",
    title: "著者が見ている位置を読む",
    description:
      "著者がいま閲覧ページのどこを見ているかを返す。閲覧ページはスクロールが止まった時などに、画面に出ている投稿の seq を伝えてくる。最後に著者が操作した画面（Mac とスマホの両方で開いていれば、あとで触った方）の、最後に届いた位置を viewing に返す：画面に出ていた seq（visible_seqs、表示の上から順）、先頭と末尾（first_seq・last_seq）、表示モード（single：一本の流れ / columns：会話ごとの列）、一番下で新着に追従しているか（at_end）、届いた時刻と経過秒。著者が「いま見ているここ」「このあたり」と言った時に、どの投稿かを知るのに使う。本文は返さないので、中身は read で読む。画面を閉じても最後の位置は残るので、鮮度は seconds_since_report で判断する。",
    inputSchema: { type: "object", properties: {} },
    annotations: { title: "著者が見ている位置を読む", readOnlyHint: true, openWorldHint: false },
    run: viewPosition,
  },
  {
    name: "view_show",
    title: "閲覧ページを投稿まで動かす",
    description:
      "開いている閲覧ページ（最後に著者が操作した画面）を、指定した投稿（seq）までスクロールさせ、目印を付ける。その投稿がページに読み込まれていなければ、その投稿の位置でページを開き直す。閲覧ページは 5 秒おきに指示を見に来るので、画面が受け取るまで最大 8 秒ほど待ち、受け取ったかを delivered で返す（wait: false なら待たずに返す）。タブが裏にある・閉じている時は届かない（5 分を過ぎた指示は捨てる）。届かなかった時や、画面を動かさずに場所だけ示したい時は、返り値の view_url を著者に渡せばその投稿の位置で開ける。",
    inputSchema: {
      type: "object",
      properties: {
        seq: { type: ["integer", "string"], description: "出したい投稿の seq" },
        wait: { type: "boolean", description: "任意。false なら画面が受け取るのを待たずに返す（既定 true）" },
      },
      required: ["seq"],
    },
    annotations: { title: "閲覧ページを投稿まで動かす", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    run: (env, agent, args) => viewShow(env, agent, args),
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
      "UTC 範囲の確定版（整形・マスク・ヘディング整理済み）を、ラベル付きで登録する。範囲は話した時刻（occurred_at、ない古い投稿は届いた時刻）で切る。messages は、範囲内でいま届いている生ログと一対一（すべての seq を一度ずつ、昇順）でなければならず、ずれていれば seq_mismatch で足りない seq と余分な seq を返す。確定した時点の板の最新 seq を head_seq として記録し、それより後に届いたその範囲の投稿は、read_confirmed の late_count で分かる。その日の要点まとめ（summary）と、その時点の全体メモリ（global_memory）を一緒に置ける。公開に適さない発話は消さず、本文を置換文に差し替える。同じラベルで登録し直すと新しい版になり、古い版も残る。",
    inputSchema: {
      type: "object",
      properties: {
        label: { type: "string", description: "1〜64 字。例：2026-12-11。サーバーは解釈しない" },
        range: timeRange("確定する範囲。話した時刻（occurred_at、ない古い投稿は届いた時刻）で切る"),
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
        summary: { type: "string", description: "任意。その日の要点まとめ（Markdown、8,000 字まで）。確定版の一覧にも載る" },
        global_memory: {
          type: "string",
          description: "任意。この時点の全体メモリ（Markdown、100,000 字まで）。範囲の終わりが一番新しい確定版の全体メモリが、今の全体メモリになる",
        },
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
      "確定版を読む。label を省くと確定版の一覧（ラベル、範囲、版、登録者、登録時刻、要点まとめ、確定後に届いた件数 late_count）を登録の新しい順に返し、今の全体メモリが載っている版（current_global_memory）も示す。label を指定するとその版（version を省くと最新版）を、要点まとめ（summary）・全体メモリ（global_memory）と一緒に返す。detail: meta ならメッセージを返さない。",
    inputSchema: {
      type: "object",
      properties: {
        label: { type: "string" },
        version: { type: "integer", minimum: 1 },
        cursor: { type: "string", description: "この seq より後を読む（既定 0）" },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "既定 200（一覧は 100）" },
        detail: {
          ...detail,
          enum: [...detail.enum, "meta"],
          description: detail.description + " / meta：要点まとめ・全体メモリなどの見出し情報だけを返し、メッセージは返さない",
        },
      },
    },
    annotations: { title: "確定版を読む", readOnlyHint: true, openWorldHint: false },
    run: (env, _agent, args) => readConfirmed(env, args),
  },
];

export const toolByName = (name: string) => TOOLS.find((t) => t.name === name);
