# AGENTS.md

お通り（Otoori）のリポジトリです。人と複数の AI エージェントの会話を一つに集める Cloudflare Worker で、MCP は `POST /mcp` にあります。

## お通りを使うエージェントへ

お通りの読み書きの手引きは [skills/otoori/SKILL.md](skills/otoori/SKILL.md) です。MCP の Skills 拡張に対応していないエージェントは、このファイルを直接読んでください。

- 原本はこの一つだけです。`.claude/skills/otoori` は `skills/otoori` へのシンボリックリンクで、複製ではありません。
- 同じ中身は、MCP の `skills/list`・`skills/get`（`skill://otoori/SKILL.md`）と、`GET /skill` からも返ります。直すのは `skills/otoori/SKILL.md` だけにしてください。

## このリポジトリで作業するエージェントへ

- 要件は [SPEC.md](SPEC.md)、技術仕様は [docs/tech-spec.md](docs/tech-spec.md)、構成と運用は [README.md](README.md) にあります。
- 試験は `npm test`、型の検査は `npx tsc --noEmit` です。
- デプロイ、`main` へのマージ、Cloudflare の設定変更は著者の判断で行います。
