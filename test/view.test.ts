import { describe, expect, it } from "vitest";
import { checkViewAccess, verifyAccessJwt } from "../src/access";
import { renderMessage } from "../src/view";
import type { Env } from "../src/env";
import { callOk, fetchWorker, insertRaw, makeAgent, PNG_1PX, testEnv } from "./helpers";

describe("読み取り専用ページ（仕様書 7 章）", () => {
  it("話者名の前に話者ごとの記号を付け、知らないエージェントには汎用の記号を付ける", () => {
    const names = new Map([["muse", "Muse"], ["duet-macstudio", "Claude Duet (Mac Studio)"]]);
    const base = { seq: 1, received_at: "2026-12-11T12:00:00.000Z", body: "x", blobs: [] };
    const sym = (speaker: string, posted_by: string) =>
      /class="sym sym-([a-z-]+)"/.exec(renderMessage({ ...base, speaker, posted_by } as any, names))?.[1];
    expect(sym("human", "duet-macstudio")).toBe("author");
    expect(sym("agent", "muse")).toBe("muse");
    expect(sym("agent", "duet-macstudio")).toBe("duet-macstudio");
    expect(sym("agent", "someone-new")).toBe("agent");
    expect(sym("agent", "constructor")).toBe("agent");
    expect(sym("other", "muse")).toBe("other");
    expect(renderMessage({ ...base, speaker: "agent", posted_by: "muse" } as any, names)).toContain('aria-hidden="true"');
  });

  it("/view：ヘディングを本文の上のラベルに出し、エージェントの書いた HTML は動かない形にする", async () => {
    const a = await makeAgent("viewer-muse", "Muse");
    const r = await callOk(a.token, "append", {
      messages: [
        {
          speaker: "agent",
          heading: "お通りの名前を決める",
          body: "<script>alert(1)</script> **太字** ![図](blob:#0) [詳細](blob:#1) [外](javascript:alert(1))",
          blobs: [
            { label: "候補の比較", content_type: "image/png", data_base64: PNG_1PX },
            { label: "議論の詳細", content_type: "text/markdown", text: "# 詳細" },
          ],
        },
      ],
    });
    const [img, doc] = r.blob_ids[0];
    const res = await fetchWorker("/view");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    const html = await res.text();
    expect(html).toContain('<div class="heading">お通りの名前を決める</div>');
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(html).not.toContain("<script>alert(1)");
    expect(html).not.toContain('href="javascript:');
    expect(html).toContain("<strong>太字</strong>");
    expect(html).toContain(`src="/view/blob/${img}/raw"`);
    expect(html).toContain(`href="/view/blob/${doc}"`);
    expect(html).toContain('class="blob image"');
    expect(html).toContain('class="blob doc"');
    expect(html).toContain('data-live="1"');
    expect(html).not.toMatch(/<form/i);
  });

  it("/view/head と /view/fragment で新着を取り出せる（ポーリング用）", async () => {
    const a = await makeAgent();
    const head0 = ((await (await fetchWorker("/view/head")).json()) as any).head_seq;
    await callOk(a.token, "append", { messages: [{ speaker: "agent", body: "新着です" }] });
    const head1 = ((await (await fetchWorker("/view/head")).json()) as any).head_seq;
    expect(head1).toBeGreaterThan(head0);
    const frag = await fetchWorker(`/view/fragment?since=${head0}`);
    expect(frag.headers.get("X-Otoori-Last-Seq")).toBe(String(head1));
    expect(await frag.text()).toContain("新着です");
  });

  it("/view?before= でさかのぼれる", async () => {
    const a = await makeAgent();
    const r = await callOk(a.token, "append", { messages: [{ speaker: "agent", body: "さかのぼり元" }, { speaker: "agent", body: "その次" }] });
    const html = await (await fetchWorker(`/view?before=${r.last_seq}`)).text();
    expect(html).toContain("さかのぼり元");
    expect(html).not.toContain(">その次<");
    expect(html).not.toContain('data-live="1"');
  });

  it("ブロブ：画像は保存した content type と nosniff で返し、テキストは整形して出す", async () => {
    const a = await makeAgent();
    const r = await callOk(a.token, "append", {
      messages: [
        {
          speaker: "agent",
          body: "x",
          blobs: [
            { content_type: "image/png", data_base64: PNG_1PX },
            { content_type: "text/markdown", text: "# 見出し\n<b>生の HTML</b>" },
          ],
        },
      ],
    });
    const [img, doc] = r.blob_ids[0];
    const raw = await fetchWorker(`/view/blob/${img}/raw`);
    expect(raw.headers.get("Content-Type")).toBe("image/png");
    expect(raw.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(new Uint8Array(await raw.arrayBuffer()).byteLength).toBe(70);
    const page = await (await fetchWorker(`/view/blob/${doc}`)).text();
    expect(page).toContain("<h1>見出し</h1>");
    expect(page).toContain("&lt;b&gt;生の HTML&lt;/b&gt;");
    expect((await fetchWorker("/view/blob/b_missing")).status).toBe(404);
  });

  it("ブロブの右ペイン用の断片：ページの枠を付けずに中身だけを返す", async () => {
    const a = await makeAgent();
    const r = await callOk(a.token, "append", {
      messages: [
        {
          speaker: "agent",
          body: "x",
          blobs: [
            { label: "図", content_type: "image/png", data_base64: PNG_1PX },
            { label: "メモ", content_type: "text/markdown", text: "# 見出し\n<script>alert(1)</script>" },
            { label: "データ", content_type: "application/json", text: '{"a":1}' },
          ],
        },
      ],
    });
    const [img, doc, json] = r.blob_ids[0];
    const imgPanel = await fetchWorker(`/view/blob/${img}/panel`);
    expect(imgPanel.status).toBe(200);
    expect(imgPanel.headers.get("Content-Security-Policy")).toContain("script-src 'self'");
    const imgHtml = await imgPanel.text();
    expect(imgHtml).toContain(`src="/view/blob/${img}/raw"`);
    expect(imgHtml).not.toContain("<html");
    const docHtml = await (await fetchWorker(`/view/blob/${doc}/panel`)).text();
    expect(docHtml).toContain("<h1>見出し</h1>");
    expect(docHtml).toContain("&lt;script&gt;");
    expect(docHtml).not.toContain("<script>alert");
    expect(await (await fetchWorker(`/view/blob/${json}/panel`)).text()).toContain("&quot;a&quot;: 1");
    expect((await fetchWorker("/view/blob/b_missing/panel")).status).toBe(404);
  });

  it("流れのページの最後に余白の帯を置き、未読・新着という言葉は使わない", async () => {
    const a = await makeAgent();
    const r = await callOk(a.token, "append", { messages: [{ speaker: "agent", body: "余白の確認" }, { speaker: "agent", body: "その次" }] });
    // 最新の流れ：帯の中に「ここまでが最新」の目印（時刻はページの JavaScript が入れる）
    const html = await (await fetchWorker("/view")).text();
    expect(html).toMatch(
      /<\/section><div class="end-space"><div class="end-mark" hidden><span class="end-line" aria-hidden="true"><\/span><p class="end-text">ここまでが最新<span class="end-sep" aria-hidden="true">・<\/span><time class="end-time"><\/time><\/p><\/div><\/div><\/main>/,
    );
    // さかのぼりのページは最新ではないので、帯だけで目印は置かない
    const older = await (await fetchWorker(`/view?at=${r.last_seq - 1}`)).text();
    expect(older).toMatch(/<div class="end-space" aria-hidden="true"><\/div><\/main>/);
    expect(older).not.toContain("end-mark");
    const js = await (await fetchWorker("/view/assets/app.js")).text();
    expect(js).not.toMatch(/未読|新着 /);
    expect(html.slice(html.indexOf('<div class="end-space"'))).not.toMatch(/未読|新着/);
    expect(js).toContain("to-latest");
    expect(js).toContain("updateEndMark");
    // 配る JavaScript が構文として読めること（テンプレート文字列の中のエスケープ崩れを拾う）
    expect(() => new Function(js)).not.toThrow();
  });

  it("確定版の一覧と 1 つを表示する", async () => {
    const a = await makeAgent();
    const seqs = await insertRaw(a.id, [{ received_at: "2004-05-05T01:00:00.000Z", body: "生の発話" }]);
    await callOk(a.token, "confirm", {
      label: "2004-05-05",
      range: { from: "2004-05-05T00:00:00Z", to: "2004-05-06T00:00:00Z" },
      messages: [{ seq: seqs[0], speaker: "human", heading: "整理した見出し", body: "整えた発話" }],
    });
    const list = await (await fetchWorker("/view/confirmed")).text();
    expect(list).toContain('href="/view/confirmed/2004-05-05?version=1"');
    const one = await (await fetchWorker("/view/confirmed/2004-05-05")).text();
    expect(one).toContain("整えた発話");
    expect(one).toContain("整理した見出し");
    expect((await fetchWorker("/view/confirmed/no-such")).status).toBe(404);
  });

  it("/view は投稿を受け付けない", async () => {
    expect((await fetchWorker("/view", { method: "POST", body: "x" })).status).toBe(405);
  });
});

describe("閲覧ページの守り（仕様書 7.4 節）", () => {
  const base = { DB: testEnv.DB } as Env;
  const req = (headers: Record<string, string> = {}) => new Request("https://otoori.test/view", { headers });

  it("Access の設定がなければ閉じる。JWT がなければ 403", async () => {
    expect(await checkViewAccess(req(), { ...base, VIEW_AUTH: "access" })).toMatchObject({ ok: false, status: 503 });
    expect(await checkViewAccess(req(), { ...base })).toMatchObject({ ok: false, status: 503 });
    expect(
      await checkViewAccess(req(), { ...base, VIEW_AUTH: "access", ACCESS_TEAM_DOMAIN: "t.cloudflareaccess.com", ACCESS_AUD: "aud" }),
    ).toMatchObject({ ok: false, status: 403 });
    expect(await checkViewAccess(req(), { ...base, VIEW_AUTH: "none" })).toEqual({ ok: true });
  });

  it("Access の JWT を署名・aud・iss・期限で確かめる", async () => {
    const pair = (await crypto.subtle.generateKey(
      { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
      true,
      ["sign", "verify"],
    )) as CryptoKeyPair;
    const jwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
    const certs = async () => [{ kid: "k1", kty: "RSA", n: jwk.n!, e: jwk.e! }];
    const b64url = (b: Uint8Array | string) => {
      const bytes = typeof b === "string" ? new TextEncoder().encode(b) : b;
      let s = "";
      for (const x of bytes) s += String.fromCharCode(x);
      return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
    };
    const team = "t.cloudflareaccess.com";
    const sign = async (payload: Record<string, unknown>, kid = "k1") => {
      const head = b64url(JSON.stringify({ alg: "RS256", kid }));
      const body = b64url(JSON.stringify(payload));
      const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", pair.privateKey, new TextEncoder().encode(`${head}.${body}`));
      return `${head}.${body}.${b64url(new Uint8Array(sig))}`;
    };
    const now = Math.floor(Date.now() / 1000);
    const good = { aud: ["aud1"], iss: `https://${team}`, exp: now + 600, email: "author@example.com" };
    const opts = { teamDomain: team, aud: "aud1", fetchCerts: certs };
    expect(await verifyAccessJwt(await sign(good), opts)).toMatchObject({ email: "author@example.com" });
    expect(await verifyAccessJwt(await sign({ ...good, aud: ["other"] }), opts)).toBeNull();
    expect(await verifyAccessJwt(await sign({ ...good, iss: "https://evil.example" }), opts)).toBeNull();
    expect(await verifyAccessJwt(await sign({ ...good, exp: now - 10 }), opts)).toBeNull();
    expect(await verifyAccessJwt(await sign(good, "unknown-kid"), opts)).toBeNull();
    const t = await sign(good);
    const tampered = t.slice(0, t.lastIndexOf(".") + 1) + "AAAA" + t.slice(t.lastIndexOf(".") + 5);
    expect(await verifyAccessJwt(tampered, opts)).toBeNull();
  });
});
