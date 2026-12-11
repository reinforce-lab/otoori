import { describe, expect, it } from "vitest";
import { call, callOk, countMessages, makeAgent, PNG_1PX } from "./helpers";

const pngOfSize = (bytes: number) => {
  const head = Uint8Array.from(atob(PNG_1PX), (c) => c.charCodeAt(0));
  const buf = new Uint8Array(bytes);
  buf.set(head);
  let bin = "";
  for (const b of buf) bin += String.fromCharCode(b);
  return btoa(bin);
};

describe("append（仕様書 5.2 節）", () => {
  it("組で送ったメッセージに、順に seq が振られる。posted_by はトークンから決まる", async () => {
    const a = await makeAgent("muse", "Muse");
    const r = await callOk(a.token, "append", {
      messages: [
        { speaker: "human", body: "名前はお通りにしよう", heading: "お通りの名前を決める", posted_by: "someone-else" },
        { speaker: "agent", body: "いい名前です" },
      ],
    });
    expect(r.last_seq).toBe(r.first_seq + 1);
    expect(r.received_at).toMatch(/Z$/);
    const rd = await callOk(a.token, "read", { since: String(r.first_seq - 1) });
    expect(rd.messages[0]).toMatchObject({ seq: r.first_seq, posted_by: "muse", heading: "お通りの名前を決める", speaker: "human" });
    expect(rd.messages[1].heading).toBeUndefined();
  });

  it("occurred_at はオフセット必須で、UTC に直して持つ", async () => {
    const a = await makeAgent();
    const bad = await call(a.token, "append", { messages: [{ speaker: "human", body: "x", occurred_at: "2026-12-11T15:22:10" }] });
    expect(bad.isError).toBe(true);
    expect(bad.data.error.code).toBe("timezone_required");
    const r = await callOk(a.token, "append", { messages: [{ speaker: "human", body: "x", occurred_at: "2026-12-11T15:22:10+09:00" }] });
    const rd = await callOk(a.token, "read", { since: String(r.first_seq - 1), limit: 1 });
    expect(rd.messages[0].occurred_at).toBe("2026-12-11T06:22:10.000Z");
  });

  it("入力の誤りを名前付きのエラーで返し、何も書かない", async () => {
    const a = await makeAgent();
    const before = await countMessages();
    const cases: [unknown, string][] = [
      [{ messages: [{ speaker: "human", body: "ok" }, { speaker: "human", body: "  " }] }, "body_required"],
      [{ messages: [{ speaker: "robot", body: "x" }] }, "invalid_speaker"],
      [{ messages: Array.from({ length: 101 }, () => ({ speaker: "human", body: "x" })) }, "too_many_messages"],
      [{ messages: [{ speaker: "human", body: "x", heading: "あ".repeat(121) }] }, "invalid_heading"],
      [{ messages: [{ speaker: "human", body: "![図](blob:#1)", blobs: [{ content_type: "text/plain", text: "a" }] }] }, "blob_ref_invalid"],
    ];
    for (const [args, code] of cases) {
      const r = await call(a.token, "append", args);
      expect(r.isError, code).toBe(true);
      expect(r.data.error.code).toBe(code);
    }
    expect(await countMessages()).toBe(before);
  });

  it("テキストと画像のブロブを受け、本文の blob:#n を ID に置き換える", async () => {
    const a = await makeAgent();
    const r = await callOk(a.token, "append", {
      messages: [
        {
          speaker: "agent",
          body: "比較です ![候補の比較](blob:#0) 詳しくは [こちら](blob:#1)",
          blobs: [
            { label: "候補名の比較", content_type: "image/png", data_base64: PNG_1PX },
            { label: "議論の詳細", content_type: "text/markdown", text: "# 詳細\n長い話" },
          ],
        },
      ],
    });
    const [img, doc] = r.blob_ids[0];
    expect(img).toMatch(/^b_/);
    const rd = await callOk(a.token, "read", { since: String(r.first_seq - 1), limit: 1 });
    const m = rd.messages[0];
    expect(m.body).toBe(`比較です ![候補の比較](blob:${img}) 詳しくは [こちら](blob:${doc})`);
    expect(m.blobs).toEqual([
      { blob_id: img, label: "候補名の比較", content_type: "image/png", bytes: 70 },
      expect.objectContaining({ blob_id: doc, label: "議論の詳細", content_type: "text/markdown" }),
    ]);
    const b = await call(a.token, "read_blob", { blob_id: img });
    expect(b.data.data_base64).toBe(PNG_1PX);
    expect(b.content.some((c: any) => c.type === "image" && c.mimeType === "image/png")).toBe(true);
    expect((await callOk(a.token, "read_blob", { blob_id: doc })).text).toBe("# 詳細\n長い話");
  });

  it("画像は 256KB まで。超えたら blob_too_large", async () => {
    const a = await makeAgent();
    const ok = await call(a.token, "append", {
      messages: [{ speaker: "agent", body: "x", blobs: [{ content_type: "image/png", data_base64: pngOfSize(256 * 1024) }] }],
    });
    expect(ok.isError).toBe(false);
    const ng = await call(a.token, "append", {
      messages: [{ speaker: "agent", body: "x", blobs: [{ content_type: "image/png", data_base64: pngOfSize(256 * 1024 + 1) }] }],
    });
    expect(ng.data.error.code).toBe("blob_too_large");
  });

  it("中身が申告と違う画像、SVG、11 個目のブロブは受け付けない", async () => {
    const a = await makeAgent();
    const jpegClaim = await call(a.token, "append", {
      messages: [{ speaker: "agent", body: "x", blobs: [{ content_type: "image/jpeg", data_base64: PNG_1PX }] }],
    });
    expect(jpegClaim.data.error.code).toBe("blob_type_not_allowed");
    const svg = await call(a.token, "append", {
      messages: [{ speaker: "agent", body: "x", blobs: [{ content_type: "image/svg+xml", text: "<svg/>" }] }],
    });
    expect(svg.data.error.code).toBe("blob_type_not_allowed");
    const many = await call(a.token, "append", {
      messages: [{ speaker: "agent", body: "x", blobs: Array.from({ length: 11 }, () => ({ content_type: "text/plain", text: "a" })) }],
    });
    expect(many.data.error.code).toBe("too_many_blobs");
  });

  it("2,000 字を超えた本文は、超えた分をブロブ「本文の続き」に畳む", async () => {
    const a = await makeAgent();
    const long = "あ".repeat(2000) + "ここから続き" + "い".repeat(100);
    const r = await callOk(a.token, "append", { messages: [{ speaker: "agent", body: long }] });
    expect(r.folded_bodies).toBe(1);
    const rd = await callOk(a.token, "read", { since: String(r.first_seq - 1), limit: 1 });
    const m = rd.messages[0];
    const blob = m.blobs[0];
    expect(blob.label).toBe("本文の続き");
    expect(m.body.startsWith("あ".repeat(2000))).toBe(true);
    expect(m.body).toContain(`[本文の続き](blob:${blob.blob_id})`);
    expect((await callOk(a.token, "read_blob", { blob_id: blob.blob_id })).text).toBe("ここから続き" + "い".repeat(100));
  });

  it("同じ idempotency_key の再送は二重に書かず、最初の結果を返す", async () => {
    const a = await makeAgent();
    const args = { messages: [{ speaker: "human", body: "一度だけ" }], idempotency_key: "muse-2026-12-11-0641" };
    const first = await callOk(a.token, "append", args);
    const before = await countMessages();
    const second = await callOk(a.token, "append", args);
    expect(second).toMatchObject({ first_seq: first.first_seq, last_seq: first.last_seq, replayed: true });
    expect(await countMessages()).toBe(before);
    // 別のエージェントが同じキーを使っても別物
    const b = await makeAgent();
    const other = await callOk(b.token, "append", args);
    expect(other.first_seq).not.toBe(first.first_seq);
  });

  it("1 時間あたりの上限を超えると rate_limited", async () => {
    const a = await makeAgent();
    const hundred = { messages: Array.from({ length: 100 }, (_, i) => ({ speaker: "agent", body: `m${i}` })) };
    for (let i = 0; i < 6; i++) await callOk(a.token, "append", hundred);
    const r = await call(a.token, "append", { messages: [{ speaker: "agent", body: "601" }] });
    expect(r.data.error.code).toBe("rate_limited");
  });
});
