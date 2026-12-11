import { invalid, OtooriError } from "./errors";
import { base64ToBytes, charLength, randomId, sha256Hex, splitAtChars } from "./util";

export const TEXT_TYPES = ["text/markdown", "text/plain", "application/json"] as const;
export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export const TEXT_LIMIT = 512 * 1024;
export const IMAGE_LIMIT = 256 * 1024;
export const MAX_BLOBS_PER_MESSAGE = 10;
export const BODY_FOLD_CHARS = 2000;
export const LABEL_MAX = 200;

export const isTextType = (t: string) => (TEXT_TYPES as readonly string[]).includes(t);
export const isImageType = (t: string) => (IMAGE_TYPES as readonly string[]).includes(t);

/** これから保存するブロブ */
export interface NewBlob {
  kind: "new";
  id: string;
  label: string;
  content_type: string;
  bytes: number;
  sha256: string;
  data: Uint8Array;
}

/** 既にあるブロブを参照するだけのもの（確定版で生ログのブロブをそのまま使う時） */
export interface ExistingBlobRef {
  kind: "existing";
  id: string;
  label: string;
}

export type PreparedBlob = NewBlob | ExistingBlobRef;

function checkMagic(type: string, data: Uint8Array): boolean {
  const at = (i: number) => data[i];
  switch (type) {
    case "image/png":
      return [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a].every((b, i) => at(i) === b);
    case "image/jpeg":
      return at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff;
    case "image/webp":
      return (
        String.fromCharCode(at(0), at(1), at(2), at(3)) === "RIFF" &&
        String.fromCharCode(at(8), at(9), at(10), at(11)) === "WEBP"
      );
    default:
      return false;
  }
}

function label(value: unknown, fallback: string, where: string): string {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value !== "string") throw invalid("invalid_label", `${where}.label は文字列で指定してください`);
  const s = value.trim();
  if (!s) return fallback;
  if (charLength(s) > LABEL_MAX) throw invalid("invalid_label", `${where}.label は ${LABEL_MAX} 字までです`);
  return s;
}

/** 入力の 1 個を検証し、保存できる形にする */
export async function prepareNewBlob(input: Record<string, unknown>, index: number, where: string): Promise<NewBlob> {
  const contentType = typeof input.content_type === "string" ? input.content_type.trim().toLowerCase() : "";
  if (!contentType) throw invalid("blob_type_not_allowed", `${where}.content_type がありません`);
  if (!isTextType(contentType) && !isImageType(contentType)) {
    throw invalid("blob_type_not_allowed", `${where}.content_type「${contentType}」は受け付けません`, {
      allowed: [...TEXT_TYPES, ...IMAGE_TYPES],
    });
  }

  let data: Uint8Array;
  if (typeof input.text === "string") {
    if (!isTextType(contentType)) {
      throw invalid("blob_type_not_allowed", `${where}：画像は text ではなく data_base64 で送ってください`);
    }
    data = new TextEncoder().encode(input.text);
  } else if (typeof input.data_base64 === "string") {
    const decoded = base64ToBytes(input.data_base64);
    if (!decoded) throw invalid("invalid_base64", `${where}.data_base64 を base64 として読めません`);
    data = decoded;
  } else {
    throw invalid("blob_data_required", `${where} には text か data_base64 が要ります`);
  }

  const limit = isImageType(contentType) ? IMAGE_LIMIT : TEXT_LIMIT;
  if (data.byteLength > limit) {
    throw new OtooriError("blob_too_large", `${where} は ${data.byteLength} バイトで、上限 ${limit} バイトを超えています`, 413, {
      bytes: data.byteLength,
      limit,
    });
  }
  if (isImageType(contentType)) {
    if (!checkMagic(contentType, data)) {
      throw invalid("blob_type_not_allowed", `${where} の中身が ${contentType} の形式ではありません`);
    }
  } else {
    try {
      new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(data);
    } catch {
      throw invalid("blob_type_not_allowed", `${where} は UTF-8 のテキストではありません`);
    }
  }

  return {
    kind: "new",
    id: randomId("b_"),
    label: label(input.label, `詳細${index + 1}`, where),
    content_type: contentType,
    bytes: data.byteLength,
    sha256: await sha256Hex(data),
    data,
  };
}

/** 本文中の blob:#n を、そのメッセージの n 番目のブロブの ID に置き換える */
export function resolveLocalRefs(body: string, blobs: { id: string }[], where: string): string {
  return body.replace(/blob:#(\d+)/g, (_m, n: string) => {
    const i = Number(n);
    if (!Number.isInteger(i) || i >= blobs.length) {
      throw invalid("blob_ref_invalid", `${where}：本文の blob:#${n} に対応するブロブがありません`, { ref: `blob:#${n}` });
    }
    return `blob:${blobs[i].id}`;
  });
}

/**
 * 本文が 2,000 字を超えたら、超えた分を text/markdown のブロブ「本文の続き」に畳む（仕様書 4.2 節）。
 * 畳んだ時は本文の末尾に、続きへのリンクを足す。
 */
export async function foldLongBody(body: string, where: string): Promise<{ body: string; folded: NewBlob | null }> {
  if (charLength(body) <= BODY_FOLD_CHARS) return { body, folded: null };
  const [head, rest] = splitAtChars(body, BODY_FOLD_CHARS);
  const blob = await prepareNewBlob({ content_type: "text/markdown", text: rest, label: "本文の続き" }, 0, `${where}（本文の続き）`);
  return { body: `${head}…\n\n[本文の続き](blob:${blob.id})`, folded: blob };
}
