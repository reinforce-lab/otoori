// 公式 MCP TypeScript SDK のクライアントから、ローカルの wrangler dev につながるかを確かめる。
// ヘッダ付き（Authorization: Bearer）のリモート MCP 接続が、そのまま通ることの確認でもある。
//
// 使い方：npm run test:e2e
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";

const PORT = Number(process.env.E2E_PORT ?? 8799);
const BASE = `http://127.0.0.1:${PORT}`;
const PNG_1PX =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

function assert(cond: unknown, message: string): asserts cond {
  if (!cond) throw new Error(`確認に失敗：${message}`);
  console.log(`  ok  ${message}`);
}

async function waitFor(url: string, ms = 60_000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // まだ起動中
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`${url} が起動しませんでした`);
}

async function connect(token: string) {
  const client = new Client({ name: "otoori-e2e", version: "0.0.0" });
  const transport = new StreamableHTTPClientTransport(new URL(`${BASE}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${token}` } },
  });
  await client.connect(transport);
  return client;
}

const structured = (r: unknown) => (r as { structuredContent: any }).structuredContent;

async function main() {
  const dir = mkdtempSync(join(tmpdir(), "otoori-e2e-"));
  const env = { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false", WRANGLER_HIDE_BANNER: "true" };
  console.log("ローカル D1 を準備します");
  execFileSync("npx", ["wrangler", "d1", "migrations", "apply", "otoori", "--local", "--persist-to", dir], {
    stdio: ["ignore", "ignore", "inherit"],
    env,
  });
  const issue = (agent: string, name: string) =>
    execFileSync("npx", ["tsx", "scripts/issue-token.ts", "--agent", agent, "--name", name, "--local", "--persist-to", dir], {
      env,
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
  const museToken = issue("muse", "Muse");
  const duetToken = issue("duet-macstudio", "Claude Duet (Mac Studio)");

  console.log("wrangler dev を起動します");
  const dev = spawn(
    "npx",
    ["wrangler", "dev", "--local", "--port", String(PORT), "--ip", "127.0.0.1", "--persist-to", dir, "--var", "VIEW_AUTH:none"],
    { env, stdio: ["ignore", "ignore", "inherit"], detached: true },
  );
  try {
    await waitFor(`${BASE}/healthz`);

    console.log("公式 SDK のクライアントで確かめます");
    const muse = await connect(museToken);
    const duet = await connect(duetToken);
    assert(muse.getServerVersion()?.name === "otoori", "initialize が通り、サーバー名が otoori");
    const tools = await muse.listTools();
    assert(tools.tools.length === 5, "tools/list が 5 つのツールを返す");

    const a = structured(
      await muse.callTool({
        name: "append",
        arguments: {
          messages: [
            { speaker: "human", heading: "お通りの動作確認", body: "Muse での会話です ![図](blob:#0)", blobs: [{ label: "図", content_type: "image/png", data_base64: PNG_1PX }] },
            { speaker: "agent", body: "受け取りました" },
          ],
        },
      }),
    );
    assert(a.last_seq === a.first_seq + 1, "Muse の append で 2 件が書ける");

    const r = structured(await duet.callTool({ name: "read", arguments: { since_my_last_post: true, detail: "headings" } }));
    assert(r.messages.length === 1 && r.messages[0].heading === "お通りの動作確認", "Duet が見出しだけで流れを掴める");
    assert(r.messages[0].posted_by === "muse", "posted_by はトークンから決まる");

    const full = structured(await duet.callTool({ name: "read", arguments: { since_my_last_post: true } }));
    const blobId = full.messages[0].blobs[0].blob_id;
    const blob = await duet.callTool({ name: "read_blob", arguments: { blob_id: blobId } });
    assert(
      (blob.content as any[]).some((c) => c.type === "image" && c.mimeType === "image/png"),
      "read_blob が画像を MCP の image として返す",
    );

    const bad = await duet.callTool({ name: "append", arguments: { messages: [{ speaker: "human", body: "x", occurred_at: "2026-12-11T10:00:00" }] } });
    assert(bad.isError === true && structured(bad).error.code === "timezone_required", "タイムゾーンのない時刻は弾かれる");

    const view = await fetch(`${BASE}/view`);
    const html = await view.text();
    assert(view.ok && html.includes("お通りの動作確認"), "閲覧ページに見出しが出る");

    await muse.close();
    await duet.close();
    console.log("すべて通りました");
  } finally {
    if (dev.pid) {
      try {
        process.kill(-dev.pid, "SIGTERM");
      } catch {
        dev.kill("SIGTERM");
      }
    }
    rmSync(dir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
