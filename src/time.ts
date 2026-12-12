import { invalid } from "./errors";

// オフセット（Z または ±HH:MM）まで書かれた ISO 8601 だけを受け付ける（仕様書 3 章）
const ISO_WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/i;
const ISO_WITHOUT_ZONE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,9})?)?)?$/;

/**
 * 時刻を UTC に直し、常に同じ形（YYYY-MM-DDTHH:MM:SS.sssZ）にそろえる。
 * 保存も比較も文字列で行うので、形をそろえることが順序の正しさの前提になる。
 */
export function toUtc(value: unknown, field: string): string {
  if (typeof value !== "string") {
    throw invalid("invalid_time", `${field} は文字列の時刻で指定してください`, { field });
  }
  const s = value.trim();
  if (!ISO_WITH_ZONE.test(s)) {
    if (ISO_WITHOUT_ZONE.test(s)) {
      throw invalid(
        "timezone_required",
        `${field} にタイムゾーンがありません。末尾に Z か +09:00 のようなオフセットを付けてください`,
        { field, value: s },
      );
    }
    throw invalid("invalid_time", `${field} は ISO 8601 の時刻で指定してください（例：2026-12-11T06:41:07Z）`, {
      field,
      value: s,
    });
  }
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) {
    throw invalid("invalid_time", `${field} の時刻を読めません`, { field, value: s });
  }
  return new Date(ms).toISOString();
}

export const nowUtc = () => new Date().toISOString();

export interface UtcRange {
  from: string;
  to: string;
}

export function toRange(value: unknown, field = "range"): UtcRange {
  if (!value || typeof value !== "object") {
    throw invalid("invalid_range", `${field} は { from, to } で指定してください`);
  }
  const r = value as Record<string, unknown>;
  const from = toUtc(r.from, `${field}.from`);
  const to = toUtc(r.to, `${field}.to`);
  if (from >= to) {
    throw invalid("invalid_range", `${field}.from は ${field}.to より前にしてください`, { from, to });
  }
  return { from, to };
}
