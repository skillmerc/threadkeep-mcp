import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PKG = path.resolve(here, "..");
export const BIN = path.join(PKG, "bin", "threadkeep-mcp.js");
export const FIXTURE = path.join(here, "fixtures", "memory");
export const NO_NETWORK = path.join(here, "no-network.mjs");
// What node --import takes: a file:// URL. A raw Windows path ("D:\\...") is read as a URL
// with the scheme "d:" and fails with ERR_UNSUPPORTED_ESM_URL_SCHEME (task 2020).
export const NO_NETWORK_URL = pathToFileURL(NO_NETWORK).href;

// Copies the fixture to a temp parent folder and adds what git cannot carry
// on every OS: a symlink to a file outside, a symlinked folder that escapes,
// a sibling "memory-old" folder (same name prefix), and a 25 MB + 1 byte file.
export function makeLibrary() {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "tk-mcp-"));
  const root = path.join(parent, "memory");
  fs.cpSync(FIXTURE, root, { recursive: true });
  fs.writeFileSync(path.join(parent, "outside.md"), "OUTSIDE_MARKER: must never be served\n");
  fs.mkdirSync(path.join(parent, "memory-old"));
  fs.writeFileSync(path.join(parent, "memory-old", "a.md"), "SIBLING_MARKER\n");
  fs.writeFileSync(path.join(parent, "memory-old", "escape.md"), "SIBLING_MARKER\n");
  let symlinks = true;
  try {
    fs.symlinkSync(path.join("..", "..", "outside.md"), path.join(root, "chatgpt", "link to outside.md"));
    fs.symlinkSync(path.join(parent, "memory-old"), path.join(root, "linked"), "dir");
  } catch {
    symlinks = false; // Windows without symlink rights: those cases still refuse as missing
  }
  const big = path.join(root, "claude", "big.md");
  fs.writeFileSync(big, "");
  fs.truncateSync(big, 25 * 1024 * 1024 + 1);
  return { parent, root, symlinks, cleanup: () => fs.rmSync(parent, { recursive: true, force: true }) };
}

export function writeIndex(root, value) {
  fs.mkdirSync(path.join(root, ".threadkeep"), { recursive: true });
  fs.writeFileSync(path.join(root, ".threadkeep", "index.json"), typeof value === "string" ? value : JSON.stringify(value));
}

export const IDS = {
  pricing: "chatgpt:6740c1f2-0001",
  kitchen: "chatgpt:6740c1f2-0002",
  refactor: "claude:8f1e0c55-0003",
  chiangmai: "claude:8f1e0c55-0004",
  sourdough: "gemini:c0ffee00-0005",
  chinese: "deepseek:a1b2c3d4-0006",
};
// Newest updated first.
export const NEWEST_FIRST = [IDS.refactor, IDS.pricing, IDS.kitchen, IDS.chinese, IDS.sourdough, IDS.chiangmai];

export function readIndex(root) {
  return JSON.parse(fs.readFileSync(path.join(root, ".threadkeep", "index.json"), "utf8"));
}

// Writes index.json and moves its mtime forward, so a change is seen even on
// file systems with coarse timestamps.
let bump = 0;
export function saveIndex(root, index) {
  const p = path.join(root, ".threadkeep", "index.json");
  fs.writeFileSync(p, JSON.stringify(index, null, 2) + "\n");
  bump += 5;
  const t = new Date(Date.now() + bump * 1000);
  fs.utimesSync(p, t, t);
}

// Site id (front matter, index.json, the site filter) to disk folder, as in the
// extension's src/memory/format.js SITE_DIRS: only notebooklm differs.
export const SITE_DIRS = { chatgpt: "chatgpt", claude: "claude", gemini: "gemini", deepseek: "deepseek", notebooklm: "notebook", grok: "grok", perplexity: "perplexity", copilot: "copilot", mistral: "mistral" };

// Writes one chat file in the MEMORY-SPEC 2.2 format and returns its index entry.
export function writeChat(root, { site = "chatgpt", id, title, created = "2026-11-25T10:00:00Z", updated = created, folder = "", tags = [], body }) {
  const q = (s) => JSON.stringify(s);
  const dir = SITE_DIRS[site] || site;
  const file = `${dir}/${created.slice(0, 10)} ${title.replace(/[\\/:*?"<>|\n]+/g, " ").trim().slice(0, 60).trim()} ${id.replace(/[^a-z0-9]/gi, "").slice(-8)}.md`;
  const text = [
    "---", "threadkeep: 1", `id: ${q(id)}`, `site: ${q(site)}`, `site_name: ${q(site)}`, `title: ${q(title)}`,
    `url: ${q(`https://example.invalid/${id}`)}`, `created: ${q(created)}`, `updated: ${q(updated)}`, "messages: 2",
    `folder: ${q(folder)}`, `tags: ${JSON.stringify(tags)}`, "pinned: false", "---",
    `# ${title}`, "", body, "",
  ].join("\n");
  fs.mkdirSync(path.join(root, dir), { recursive: true });
  fs.writeFileSync(path.join(root, file), text);
  return { id, file, site, title, updated, messages: 2, folder, tags, sha256: "1".repeat(64), bytes: Buffer.byteLength(text) };
}
