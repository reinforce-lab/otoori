// エージェント別のトークンを発行する（仕様書 9.2 節・案 A）。
// トークンは一度だけ表示し、D1 には SHA-256 のハッシュと先頭部分だけを入れる。平文はサーバーに残らない。
//
// 使い方：
//   npm run issue-token -- --agent muse --name "Muse" --remote
//   npm run issue-token -- --agent duet-macstudio --name "Claude Duet (Mac Studio)" --remote
//   npm run issue-token -- --agent muse-peek --scope peek --for-agent muse --remote  # peek-min 専用（案1の見張り用）
//   npm run issue-token -- --agent muse --revoke --remote      # 失効させる
//   --local を付けると wrangler dev 用のローカル D1 に入れる。--dry-run は SQL を表示するだけ
//
// 同じ --agent で発行し直すと、そのエージェントのトークンが新しいものに置き換わり、古いトークンはすぐ使えなくなる。
import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";

interface Args {
  agent?: string;
  name?: string;
  scope?: string;
  forAgent?: string;
  db: string;
  target: "--remote" | "--local";
  revoke: boolean;
  dryRun: boolean;
  persistTo?: string;
}

function parseArgs(argv: string[]): Args {
  const args: Args = { db: "otoori", target: "--local", revoke: false, dryRun: false };
  let target: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${a} の値がありません`);
      return v;
    };
    if (a === "--agent") args.agent = next();
    else if (a === "--name") args.name = next();
    else if (a === "--scope") args.scope = next();
    else if (a === "--for-agent") args.forAgent = next();
    else if (a === "--db") args.db = next();
    else if (a === "--remote" || a === "--local") target = a;
    else if (a === "--revoke") args.revoke = true;
    else if (a === "--dry-run") args.dryRun = true;
    else if (a === "--persist-to") args.persistTo = next();
    else throw new Error(`知らない引数です：${a}`);
  }
  if (!target && !args.dryRun) throw new Error("--remote（本番の D1）か --local（wrangler dev 用）を指定してください");
  args.target = (target ?? "--local") as Args["target"];
  return args;
}

const sqlString = (s: string) => `'${s.replace(/'/g, "''")}'`;

function runSql(args: Args, sql: string) {
  if (args.dryRun) {
    console.log(sql);
    return;
  }
  const cmd = ["wrangler", "d1", "execute", args.db, args.target, "--command", sql];
  if (args.persistTo) cmd.push("--persist-to", args.persistTo);
  execFileSync("npx", cmd, { stdio: ["ignore", "ignore", "inherit"] });
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const agent = args.agent ?? "";
  if (!/^[a-z0-9][a-z0-9-]{0,31}$/.test(agent)) {
    throw new Error("--agent は英小文字・数字・ハイフンで 32 字まで（例：muse、duet-macstudio）");
  }
  const now = new Date().toISOString();

  if (args.revoke) {
    runSql(args, `UPDATE agents SET revoked_at = ${sqlString(now)} WHERE id = ${sqlString(agent)};`);
    console.error(`${agent} のトークンを失効させました。`);
    return;
  }

  const scope = args.scope ?? "full";
  if (scope !== "full" && scope !== "peek") throw new Error("--scope は full か peek です");
  if (args.forAgent !== undefined && !/^[a-z0-9][a-z0-9-]{0,31}$/.test(args.forAgent)) {
    throw new Error("--for-agent は英小文字・数字・ハイフンで 32 字まで");
  }
  const forAgent = scope === "peek" ? (args.forAgent ?? null) : null;

  const token = `otr_${agent}_${randomBytes(32).toString("base64url")}`;
  const hash = createHash("sha256").update(token).digest("hex");
  const prefix = token.slice(0, `otr_${agent}_`.length + 4);
  const name = args.name ?? agent;
  const sql =
    `INSERT INTO agents (id, display_name, token_hash, token_prefix, created_at, scope, for_agent) ` +
    `VALUES (${sqlString(agent)}, ${sqlString(name)}, ${sqlString(hash)}, ${sqlString(prefix)}, ${sqlString(now)}, ` +
    `${sqlString(scope)}, ${forAgent === null ? "NULL" : sqlString(forAgent)}) ` +
    `ON CONFLICT(id) DO UPDATE SET display_name = excluded.display_name, token_hash = excluded.token_hash, ` +
    `token_prefix = excluded.token_prefix, revoked_at = NULL, scope = excluded.scope, for_agent = excluded.for_agent;`;
  runSql(args, sql);

  console.error(`エージェント「${name}」（${agent}）のトークンを発行しました。この表示は一度きりです。`);
  console.error("エージェントの秘密情報の置き場に入れてください。設定ファイルやリポジトリに平文で書かないでください。");
  console.log(token);
}

try {
  main();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
