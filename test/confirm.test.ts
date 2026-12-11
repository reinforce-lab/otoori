import { describe, expect, it } from "vitest";
import { call, callOk, insertRaw, makeAgent, PNG_1PX } from "./helpers";

const DAY = (d: number) => ({
  from: `2002-03-${String(d).padStart(2, "0")}T00:00:00+09:00`,
  to: `2002-03-${String(d + 1).padStart(2, "0")}T00:00:00+09:00`,
});
const at = (d: number, hhmm: string) => `2002-03-${String(d).padStart(2, "0")}T${hhmm}:00+09:00`;
const utc = (s: string) => new Date(s).toISOString();

async function day(agentId: string, d: number) {
  return insertRaw(agentId, [
    { received_at: utc(at(d, "09:00")), body: "おはよう。今日は名前を決めたい", heading: "名前" },
    { received_at: utc(at(d, "09:05")), body: "トークンは otr_secret_abc です", speaker: "agent" },
    { received_at: utc(at(d, "23:59")), body: "おやすみ" },
  ]);
}

describe("confirm と read_confirmed（仕様書 4.4・5.2 節）", () => {
  it("範囲内の生ログと一対一でなければ seq_mismatch（足りない・余分・順序）", async () => {
    const a = await makeAgent();
    const seqs = await day(a.id, 1);
    const base = (s: number) => ({ seq: s, speaker: "human", body: "x" });
    const missing = await call(a.token, "confirm", { label: "2002-03-01", range: DAY(1), messages: [base(seqs[0]), base(seqs[1])] });
    expect(missing.data.error.code).toBe("seq_mismatch");
    expect(missing.data.error.details.missing).toEqual([seqs[2]]);
    const extra = await call(a.token, "confirm", {
      label: "2002-03-01",
      range: DAY(1),
      messages: [...seqs.map(base), base(seqs[2] + 1000)],
    });
    expect(extra.data.error.details.extra).toEqual([seqs[2] + 1000]);
    const reversed = await call(a.token, "confirm", { label: "2002-03-01", range: DAY(1), messages: [...seqs].reverse().map(base) });
    expect(reversed.data.error.details.ordered).toBe(false);
  });

  it("確定版を登録して読める。生ログは変わらない", async () => {
    const a = await makeAgent("muse-c", "Muse");
    const seqs = await day(a.id, 2);
    const r = await callOk(a.token, "confirm", {
      label: "2002-03-02",
      range: DAY(2),
      note: "整形・マスク済み",
      messages: [
        { seq: seqs[0], speaker: "human", heading: "お通りの名前を決める", body: "おはよう。今日は名前を決めたい。" },
        { seq: seqs[1], speaker: "agent", body: "［ここにトークンに関する情報がありましたが削除しました］", redactions: 1 },
        { seq: seqs[2], speaker: "human", body: "おやすみ" },
      ],
    });
    expect(r).toMatchObject({ label: "2002-03-02", version: 1, message_count: 3 });

    const c = await callOk(a.token, "read_confirmed", { label: "2002-03-02" });
    expect(c).toMatchObject({ version: 1, latest_version: 1, note: "整形・マスク済み", registered_by: "muse-c" });
    expect(c.range).toEqual({ from: "2002-03-01T15:00:00.000Z", to: "2002-03-02T15:00:00.000Z" });
    expect(c.messages[0]).toMatchObject({ seq: seqs[0], heading: "お通りの名前を決める", posted_by: "muse-c" });
    expect(c.messages[1]).toMatchObject({ redactions: 1 });
    expect(c.messages[1].body).toContain("削除しました");

    const raw = await callOk(a.token, "read", { range: DAY(2) });
    expect(raw.messages[1].body).toBe("トークンは otr_secret_abc です");
  });

  it("同じラベルで登録し直すと新しい版になり、古い版も読める", async () => {
    const a = await makeAgent();
    const b = await makeAgent();
    const seqs = await day(a.id, 3);
    const msgs = (suffix: string) => seqs.map((s) => ({ seq: s, speaker: "human", body: `本文${suffix}` }));
    await callOk(a.token, "confirm", { label: "2002-03-03", range: DAY(3), messages: msgs("v1") });
    // 確定版の登録は、どのエージェントのトークンでも同じ操作でできる
    const v2 = await callOk(b.token, "confirm", { label: "2002-03-03", range: DAY(3), messages: msgs("v2") });
    expect(v2.version).toBe(2);
    expect((await callOk(a.token, "read_confirmed", { label: "2002-03-03" })).messages[0].body).toBe("本文v2");
    expect((await callOk(a.token, "read_confirmed", { label: "2002-03-03", version: 1 })).messages[0].body).toBe("本文v1");
    const list = await callOk(a.token, "read_confirmed", {});
    const mine = list.confirmed.filter((c: any) => c.label === "2002-03-03");
    expect(mine.map((c: any) => c.version)).toEqual([2, 1]);
    expect(mine[0]).toMatchObject({ registered_by: b.id, message_count: 3 });
    expect((await call(a.token, "read_confirmed", { label: "2002-03-03", version: 9 })).data.error.code).toBe("not_found");
  });

  it("ブロブは生ログのものを参照するか、マスクした画像を新しく上げて差し替える", async () => {
    const a = await makeAgent();
    const up = await callOk(a.token, "append", {
      messages: [{ speaker: "agent", body: "x", blobs: [{ label: "画面", content_type: "image/png", data_base64: PNG_1PX }] }],
    });
    const rawBlob = up.blob_ids[0][0];
    const seqs = await day(a.id, 4);
    const r = await callOk(a.token, "confirm", {
      label: "2002-03-04",
      range: DAY(4),
      messages: [
        { seq: seqs[0], speaker: "human", body: "図 ![画面](blob:#0)", blobs: [{ blob_id: rawBlob, label: "画面" }] },
        {
          seq: seqs[1],
          speaker: "agent",
          body: "マスク済み ![写し](blob:#0)",
          blobs: [{ label: "画面の写し（一部マスク）", content_type: "image/png", data_base64: PNG_1PX }],
        },
        { seq: seqs[2], speaker: "human", body: "おやすみ" },
      ],
    });
    const c = await callOk(a.token, "read_confirmed", { label: r.label });
    expect(c.messages[0].blobs[0]).toMatchObject({ blob_id: rawBlob, label: "画面" });
    expect(c.messages[0].body).toBe(`図 ![画面](blob:${rawBlob})`);
    const masked = c.messages[1].blobs[0];
    expect(masked.blob_id).not.toBe(rawBlob);
    expect(c.messages[1].body).toBe(`マスク済み ![写し](blob:${masked.blob_id})`);

    const bad = await call(a.token, "confirm", {
      label: "2002-03-04",
      range: DAY(4),
      messages: seqs.map((s) => ({ seq: s, speaker: "human", body: "x", blobs: [{ blob_id: "b_unknown" }] })),
    });
    expect(bad.data.error.code).toBe("blob_not_found");
  });

  it("確定版でも detail: headings で見出しを走査できる", async () => {
    const a = await makeAgent();
    const seqs = await day(a.id, 5);
    await callOk(a.token, "confirm", {
      label: "2002-03-05",
      range: DAY(5),
      messages: [
        { seq: seqs[0], speaker: "human", heading: "名前", body: "a" },
        { seq: seqs[1], speaker: "agent", body: "b" },
        { seq: seqs[2], speaker: "human", heading: "終わり", body: "c" },
      ],
    });
    const h = await callOk(a.token, "read_confirmed", { label: "2002-03-05", detail: "headings" });
    expect(h.messages.map((m: any) => [m.heading, m.following_count, m.body])).toEqual([
      ["名前", 2, undefined],
      ["終わり", 1, undefined],
    ]);
  });

  it("書き込みのない範囲も、0 件の確定版として登録できる", async () => {
    const a = await makeAgent();
    const r = await callOk(a.token, "confirm", {
      label: "1999-01-01",
      range: { from: "1999-01-01T00:00:00+09:00", to: "1999-01-02T00:00:00+09:00" },
      messages: [],
    });
    expect(r.message_count).toBe(0);
  });

});
