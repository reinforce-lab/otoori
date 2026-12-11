// 秘密（トークンやパスワード）を誤って書き込んだ時だけ使う、API の外の手作業（仕様書 4.5 節）。
// 生ログは消さない方針だが、この場合だけ著者が手元から本文を置換文に差し替える。
// MCP にも素の HTTP にも出さない。エージェントは他者の投稿を変えられない。
//
// 使い方：
//   npm run redact-message -- --seq 1234 --what "トークン" --remote
//     → seq 1234 の本文を「［ここにトークンに関する情報がありましたが削除しました］」に差し替える
//   npm run redact-message -- --blob b_7f3k2m9qa2xz --what "パスワード" --remote
//     → ブロブの中身を置換文のテキストに差し替える（画像も同じ。種類は text/plain になる）
//   同じ発話が確定版に入っている場合は --confirmed も付けると、確定版の本文も差し替える
//   --dry-run は SQL を表示するだけ
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

function parse(argv: string[]) {
  const a: { seq?: number; blob?: string; what?: string; db: string; target?: string; confirmed: boolean; dryRun: boolean } = {
    db: "otoori",
    confirmed: false,
    dryRun: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i];
    const next = () => {
      const v = argv[++i];
      if (v === undefined) throw new Error(`${k} の値がありません`);
      return v;
    };
    if (k === "--seq") a.seq = Number(next());
    else if (k === "--blob") a.blob = next();
    else if (k === "--what") a.what = next();
    else if (k === "--db") a.db = next();
    else if (k === "--remote" || k === "--local") a.target = k;
    else if (k === "--confirmed") a.confirmed = true;
    else if (k === "--dry-run") a.dryRun = true;
    else throw new Error(`知らない引数です：${k}`);
  }
  return a;
}

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;

function main() {
  const a = parse(process.argv.slice(2));
  if (!a.what) throw new Error("--what に、消した情報の種類を書いてください（例：トークン）");
  if (!a.target && !a.dryRun) throw new Error("--remote か --local を指定してください");
  if ((a.seq === undefined) === (a.blob === undefined)) throw new Error("--seq か --blob のどちらか一つを指定してください");
  const text = `［ここに${a.what}に関する情報がありましたが削除しました］`;
  const statements: string[] = [];

  if (a.seq !== undefined) {
    if (!Number.isInteger(a.seq) || a.seq < 1) throw new Error("--seq は正の整数です");
    statements.push(`UPDATE messages SET body = ${q(text)} WHERE seq = ${a.seq};`);
    if (a.confirmed) {
      statements.push(`UPDATE confirmed_messages SET body = ${q(text)}, redactions = redactions + 1 WHERE seq = ${a.seq};`);
    }
  } else {
    if (!/^b_[a-z0-9]{1,40}$/.test(a.blob!)) throw new Error("--blob はブロブの ID（b_ で始まる）です");
    const bytes = Buffer.from(text, "utf8");
    const sha = createHash("sha256").update(bytes).digest("hex");
    statements.push(
      `UPDATE blobs SET content_type = 'text/plain', bytes = ${bytes.length}, sha256 = ${q(sha)}, ` +
        `data = X'${bytes.toString("hex")}' WHERE id = ${q(a.blob!)};`,
    );
  }

  const sql = statements.join(" ");
  if (a.dryRun) {
    console.log(sql);
    return;
  }
  execFileSync("npx", ["wrangler", "d1", "execute", a.db, a.target!, "--command", sql], { stdio: "inherit" });
  console.error("差し替えました。");
}

try {
  main();
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
