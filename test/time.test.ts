import { describe, expect, it } from "vitest";
import { toRange, toUtc } from "../src/time";

describe("時刻（仕様書 3 章）", () => {
  it("Z 付きはそのまま、ミリ秒まで揃えた UTC にする", () => {
    expect(toUtc("2026-12-11T06:41:07Z", "t")).toBe("2026-12-11T06:41:07.000Z");
  });
  it("オフセット付きは UTC に直す", () => {
    expect(toUtc("2026-12-11T15:41:07+09:00", "t")).toBe("2026-12-11T06:41:07.000Z");
    expect(toUtc("2026-12-11T00:30:00-05:00", "t")).toBe("2026-12-11T05:30:00.000Z");
  });
  it("タイムゾーンのない時刻は timezone_required で弾く", () => {
    expect(() => toUtc("2026-12-11T06:41:07", "t")).toThrowError(expect.objectContaining({ code: "timezone_required" }));
    expect(() => toUtc("2026-12-11", "t")).toThrowError(expect.objectContaining({ code: "timezone_required" }));
  });
  it("時刻として読めないものは invalid_time", () => {
    expect(() => toUtc("yesterday", "t")).toThrowError(expect.objectContaining({ code: "invalid_time" }));
    expect(() => toUtc(123, "t")).toThrowError(expect.objectContaining({ code: "invalid_time" }));
  });
  it("Asia/Tokyo の一日は UTC の前日 15:00 から当日 15:00 まで", () => {
    expect(toRange({ from: "2026-12-11T00:00:00+09:00", to: "2026-12-12T00:00:00+09:00" })).toEqual({
      from: "2026-12-10T15:00:00.000Z",
      to: "2026-12-11T15:00:00.000Z",
    });
  });
  it("from が to 以降なら invalid_range", () => {
    expect(() => toRange({ from: "2026-12-11T00:00:00Z", to: "2026-12-11T00:00:00Z" })).toThrowError(
      expect.objectContaining({ code: "invalid_range" }),
    );
  });
});
