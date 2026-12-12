// スキルの配布（Issue #3）。MCP の Skills 拡張（SEP-2640）と、素の HTTP の両方で出す。
// 中身の正本はリポジトリの skills/<名前>/ にあるファイルだけ。ここではそれを Text モジュールとして
// 取り込み（wrangler.jsonc の rules）、ダイジェストとサイズを実行時に計算する。手で写した複製は持たない。
import otooriSkillMd from "../skills/otoori/SKILL.md";
import { sha256Hex } from "./util";

export const SKILLS_EXTENSION = "io.modelcontextprotocol/skills";

interface SkillSource {
  /** skill://<skillPath>/... の <skillPath>。最後の区切りは frontmatter の name と一致させる */
  skillPath: string;
  /** スキルのディレクトリ内のファイル。SKILL.md を必ず含む */
  files: { path: string; content: string; mimeType: string }[];
}

const SOURCES: SkillSource[] = [
  { skillPath: "otoori", files: [{ path: "SKILL.md", content: otooriSkillMd, mimeType: "text/markdown" }] },
];

export interface SkillManifestEntry {
  uri: string;
  digest: string;
  size: number;
}

export interface SkillEntry {
  uri: string;
  frontmatter: Record<string, unknown>;
  resources: SkillManifestEntry[];
}

interface SkillFile {
  uri: string;
  skillPath: string;
  path: string;
  mimeType: string;
  bytes: Uint8Array;
  text: string;
  digest: string;
}

interface Built {
  entries: SkillEntry[];
  files: Map<string, SkillFile>;
}

let built: Promise<Built> | null = null;

/** 起動後最初の呼び出しで一度だけ組み立てる（ファイルは Worker に焼き込まれていて、実行中は変わらない） */
function build(): Promise<Built> {
  built ??= (async () => {
    const entries: SkillEntry[] = [];
    const files = new Map<string, SkillFile>();
    for (const src of SOURCES) {
      const skillMd = src.files.find((f) => f.path === "SKILL.md");
      if (!skillMd) throw new Error(`skill ${src.skillPath} has no SKILL.md`);
      const frontmatter = parseFrontmatter(skillMd.content);
      const name = src.skillPath.split("/").pop();
      if (frontmatter.name !== name) {
        throw new Error(`skill ${src.skillPath}: frontmatter name ${String(frontmatter.name)} must equal ${name}`);
      }
      const resources: SkillManifestEntry[] = [];
      for (const f of src.files) {
        const bytes = new TextEncoder().encode(f.content);
        const uri = `skill://${src.skillPath}/${f.path}`;
        const digest = `sha256:${await sha256Hex(bytes)}`;
        files.set(uri, { uri, skillPath: src.skillPath, path: f.path, mimeType: f.mimeType, bytes, text: f.content, digest });
        resources.push({ uri, digest, size: bytes.byteLength });
      }
      entries.push({ uri: `skill://${src.skillPath}/SKILL.md`, frontmatter, resources });
    }
    return { entries, files };
  })();
  return built;
}

export async function listSkills(): Promise<SkillEntry[]> {
  return (await build()).entries;
}

/** skills/get。uri は SKILL.md の URI。知らなければ null */
export async function getSkill(uri: string): Promise<SkillEntry | null> {
  return (await build()).entries.find((e) => e.uri === uri) ?? null;
}

/** resources/list に載せる Resource の一覧。SKILL.md には frontmatter の name と description を付ける */
export async function listSkillResources(): Promise<Record<string, unknown>[]> {
  const { entries, files } = await build();
  const out: Record<string, unknown>[] = [];
  for (const e of entries) {
    for (const r of e.resources) {
      const f = files.get(r.uri)!;
      const isSkillMd = r.uri === e.uri;
      out.push({
        uri: r.uri,
        name: isSkillMd ? String(e.frontmatter.name) : f.path,
        ...(isSkillMd ? { description: String(e.frontmatter.description) } : {}),
        mimeType: f.mimeType,
        size: r.size,
      });
    }
  }
  return out;
}

/** resources/read の中身。知らない URI は null */
export async function readSkillResource(uri: string): Promise<{ uri: string; mimeType: string; text: string } | null> {
  const f = (await build()).files.get(uri);
  return f ? { uri: f.uri, mimeType: f.mimeType, text: f.text } : null;
}

/** 素の HTTP で配るファイル（GET /skill と GET /skills/<skillPath>/<path>） */
export async function skillFileForPath(pathname: string): Promise<{ bytes: Uint8Array; mimeType: string; digest: string } | null> {
  const { entries, files } = await build();
  let uri: string | undefined;
  if (pathname === "/skill" || pathname === "/skill/") {
    uri = entries.find((e) => e.uri === "skill://otoori/SKILL.md")?.uri;
  } else if (pathname.startsWith("/skills/")) {
    uri = `skill://${pathname.slice("/skills/".length)}`;
  }
  const f = uri ? files.get(uri) : undefined;
  return f ? { bytes: f.bytes, mimeType: f.mimeType, digest: f.digest } : null;
}

/**
 * SKILL.md 冒頭の YAML frontmatter を JSON にする。
 * 依存を増やさないため、今のスキルが使う形（トップレベルの「キー: 値」、値は素の文字列か引用符付きの文字列）
 * だけを読む。それ以外の書き方（入れ子、リスト、ブロック文字列）が来たら、黙って取りこぼさずに例外にする。
 * 仕様上 frontmatter は SKILL.md と同一内容でなければならないので、読めない時に推測で埋めない。
 */
export function parseFrontmatter(md: string): Record<string, unknown> {
  const text = md.replace(/^﻿/, "");
  const m = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  if (!m) throw new Error("SKILL.md must start with YAML frontmatter");
  const out: Record<string, unknown> = {};
  for (const raw of m[1].split(/\r?\n/)) {
    if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
    const kv = /^([A-Za-z0-9_-]+):[ \t]*(.*)$/.exec(raw);
    if (!kv) throw new Error(`unsupported frontmatter line: ${raw}`);
    const [, key, rest] = kv;
    if (key in out) throw new Error(`duplicate frontmatter key: ${key}`);
    out[key] = parseScalar(rest.trimEnd(), raw);
  }
  if (typeof out.name !== "string" || typeof out.description !== "string") {
    throw new Error("frontmatter needs string name and description");
  }
  return out;
}

function parseScalar(v: string, line: string): string {
  if (v === "" || /^[|>]/.test(v) || /^[[{&*!%@`]/.test(v)) throw new Error(`unsupported frontmatter value: ${line}`);
  if (v.startsWith('"')) {
    try {
      const s = JSON.parse(v);
      if (typeof s === "string") return s;
    } catch {
      // 下で例外にする
    }
    throw new Error(`unsupported frontmatter value: ${line}`);
  }
  if (v.startsWith("'")) {
    if (!v.endsWith("'") || v.length < 2) throw new Error(`unsupported frontmatter value: ${line}`);
    return v.slice(1, -1).replace(/''/g, "'");
  }
  // 素の文字列。YAML として別の型に読まれる値やコメント付きの値は扱わない
  if (/\s#/.test(v) || /^(true|false|null|~|yes|no|on|off)$/i.test(v) || /^[-+]?(\d|\.\d)/.test(v)) {
    throw new Error(`unsupported frontmatter value: ${line}`);
  }
  if (/:\s/.test(v)) throw new Error(`unsupported frontmatter value: ${line}`);
  return v;
}
