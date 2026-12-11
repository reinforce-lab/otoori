import { describe, expect, it } from "vitest";
import { api, insertRaw, makeAgent } from "./helpers";

describe("素の HTTP の窓口（仕様書 5.3 節）", () => {
  it("append → read → blob が MCP と同じ形で使える", async () => {
    const a = await makeAgent();
    const res = await api(a.token, "/api/append", {
      method: "POST",
      body: JSON.stringify({
        messages: [{ speaker: "human", body: "HTTP から", heading: "窓口", blobs: [{ label: "メモ", content_type: "text/plain", text: "中身" }] }],
      }),
    });
    expect(res.status).toBe(200);
    const r = (await res.json()) as any;
    const rd = (await (await api(a.token, `/api/read?since=${r.first_seq - 1}&limit=1`)).json()) as any;
    expect(rd.messages[0]).toMatchObject({ body: "HTTP から", heading: "窓口", posted_by: a.id });
    const blob = (await (await api(a.token, `/api/blob/${r.blob_ids[0][0]}`)).json()) as any;
    expect(blob).toMatchObject({ content_type: "text/plain", text: "中身" });
  });

  it("from / to で範囲を読み、confirm と confirmed も使える", async () => {
    const a = await makeAgent();
    const seqs = await insertRaw(a.id, [{ received_at: "2003-04-04T01:00:00.000Z", body: "その日" }]);
    const from = encodeURIComponent("2003-04-04T09:00:00+09:00");
    const to = encodeURIComponent("2003-04-05T09:00:00+09:00");
    const rd = (await (await api(a.token, `/api/read?from=${from}&to=${to}`)).json()) as any;
    expect(rd.messages.map((m: any) => m.seq)).toEqual(seqs);

    const conflict = await api(a.token, "/api/confirm", {
      method: "POST",
      body: JSON.stringify({ label: "2003-04-04", range: { from: "2003-04-04T00:00:00Z", to: "2003-04-05T00:00:00Z" }, messages: [] }),
    });
    expect(conflict.status).toBe(409);
    expect(((await conflict.json()) as any).error.details.missing).toEqual(seqs);

    const ok = await api(a.token, "/api/confirm", {
      method: "POST",
      body: JSON.stringify({
        label: "2003-04-04",
        range: { from: "2003-04-04T00:00:00Z", to: "2003-04-05T00:00:00Z" },
        messages: [{ seq: seqs[0], speaker: "human", body: "その日（整形済み）" }],
      }),
    });
    expect(ok.status).toBe(200);
    const c = (await (await api(a.token, "/api/confirmed?label=2003-04-04")).json()) as any;
    expect(c.messages[0].body).toBe("その日（整形済み）");
  });

  it("状態コード：401・400・404・413", async () => {
    const a = await makeAgent();
    const unauth = await api(null, "/api/read");
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("WWW-Authenticate")).toContain("Bearer");
    expect((await api(a.token, "/api/read?from=2026-01-01T00:00:00&to=2026-01-02T00:00:00Z")).status).toBe(400);
    expect((await api(a.token, "/api/blob/b_none")).status).toBe(404);
    const big = btoa("x".repeat(600 * 1024));
    const tooLarge = await api(a.token, "/api/append", {
      method: "POST",
      body: JSON.stringify({ messages: [{ speaker: "agent", body: "x", blobs: [{ content_type: "text/plain", data_base64: big }] }] }),
    });
    expect(tooLarge.status).toBe(413);
    expect(((await tooLarge.json()) as any).error.code).toBe("blob_too_large");
    expect((await api(a.token, "/api/append", { method: "POST", body: "{" })).status).toBe(400);
  });
});
