// Contract test (task 1954, M-11): the extension's REAL writer makes the folder, this server reads it.
// 1. src/memory/sync.js (syncMemory, which renders with src/memory/format.js) writes the M-02 fixture
//    library (threadkeep/tests/fixtures/memory/library.json) to a temp folder on disk through a Node
//    fs-backed directory handle (test/fs-handle.mjs).
// 2. The real bin starts on that folder through the SDK stdio client, network blocked.
// 3. list_chats returns every chat; get_chat, looked up by each stored id, returns the file's body
//    exactly; search_chats finds known words; the hostile titles ("---", "CON", "yes", a U+2028 line
//    separator, an emoji, quotes) come back unchanged.
// 4. A resync (one title changed, one chat removed) is served without restarting the server, and an
//    idle resync writes nothing.
// If the extension source is not next to this package the test skips, except in CI, where it fails:
// the workflow's sparse checkout must carry it.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { BIN, NO_NETWORK_URL, PKG } from "./helpers.mjs";
import { FsDirHandle } from "./fs-handle.mjs";

const EXT = path.resolve(PKG, "..", "threadkeep");
const SYNC_JS = path.join(EXT, "src", "memory", "sync.js");
const FORMAT_JS = path.join(EXT, "src", "memory", "format.js");
const FIX = path.join(EXT, "tests", "fixtures", "memory");
const HAVE_EXT = fs.existsSync(SYNC_JS) && fs.existsSync(path.join(FIX, "library.json"));
const skip = !HAVE_EXT && !process.env.CI && "extension source not next to this package";
const NOW = Date.parse("2026-11-28T12:00:00Z"); // the golden folder's writtenAt

const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

function walk(root, rel = "") {
  const out = [];
  for (const e of fs.readdirSync(path.join(root, rel), { withFileTypes: true })) {
    const r = rel ? `${rel}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...walk(root, r));
    else out.push(r);
  }
  return out.sort();
}

// The body get_chat must return: everything after the front matter's closing "---" line.
function bodyOf(text) {
  assert.ok(text.startsWith("---\n"), "file starts with front matter");
  const end = text.indexOf("\n---\n", 3);
  assert.ok(end > 0, "front matter closes");
  return text.slice(end + 5);
}

async function start(t, root) {
  const transport = new StdioClientTransport({ command: process.execPath, args: ["--import", NO_NETWORK_URL, BIN, "--dir", root], stderr: "pipe" });
  const log = { text: "" };
  transport.stderr.on("data", (d) => { log.text += d; });
  const client = new Client({ name: "threadkeep-mcp-contract", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(transport);
  const call = async (name, args = {}) => {
    const res = await client.callTool({ name, arguments: args });
    return { res, texts: res.content.map((c) => c.text) };
  };
  return { call, log };
}

test("contract: the extension's sync.js writes a folder on disk and threadkeep-mcp serves every chat by its stored id", { skip }, async (t) => {
  assert.ok(HAVE_EXT, `extension writer missing at ${path.relative(PKG, SYNC_JS)}: add it to the workflow's sparse checkout`);
  const S = await import(pathToFileURL(SYNC_JS).href);
  const M = await import(pathToFileURL(FORMAT_JS).href);
  const LIB = JSON.parse(fs.readFileSync(path.join(FIX, "library.json"), "utf8"));
  assert.equal(LIB.chats.length, 5);

  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "tk-mcp-contract-"));
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }));
  const root = path.join(parent, "memory");
  fs.mkdirSync(root);
  const dir = new FsDirHandle(root);
  const opts = (chats, now = NOW) => ({ chats, folders: LIB.folders, now, appVersion: "2.1.0" });

  // 1. The real writer.
  const first = await S.syncMemory(dir, opts(LIB.chats));
  assert.equal(first.plan.blocked ?? null, null, "plan not blocked");
  assert.equal(first.result.ok, true, `sync ok (${first.result.error})`);
  assert.deepEqual(first.plan.ops.filter((o) => o.op === "create" && o.id).map((o) => o.id).sort(), LIB.chats.map((c) => M.chatIdOf(c)).sort(), "one new file per chat");
  const files = walk(root);
  assert.ok(!files.some((f) => f.includes(".crswap-")), "no side files left by the handle");

  // The writer on disk equals the M-02 golden folder byte for byte (sync.json is the journal sync.js
  // adds; the golden folder is rendered by format.js alone).
  const golden = path.join(FIX, "golden");
  if (fs.existsSync(golden)) {
    const want = walk(golden);
    assert.deepEqual(files.filter((f) => f !== S.SYNC_STATE_FILE), want, "same file list as the golden folder");
    for (const f of want) assert.ok(fs.readFileSync(path.join(root, f)).equals(fs.readFileSync(path.join(golden, f))), `${f} equals golden`);
  }

  const index = JSON.parse(fs.readFileSync(path.join(root, M.INDEX_JSON_FILE), "utf8"));
  const byId = new Map(index.chats.map((e) => [e.id, e]));
  const libById = new Map(LIB.chats.map((c) => [M.chatIdOf(c), c]));
  assert.deepEqual([...byId.keys()].sort(), [...libById.keys()].sort(), "index.json holds every stored id");
  for (const e of index.chats) {
    const bytes = fs.readFileSync(path.join(root, e.file));
    assert.equal(sha(bytes), e.sha256, `${e.file} sha256 matches index.json`);
    assert.equal(bytes.length, e.bytes, `${e.file} size matches index.json`);
  }

  // 2. The server on that folder.
  const { call, log } = await start(t, root);

  // 3a. list_chats returns every chat, ids and hostile titles unchanged.
  const listed = JSON.parse((await call("list_chats", { limit: 100 })).texts[0]);
  assert.equal(listed.total, 5);
  assert.equal(listed.next_cursor, undefined);
  assert.deepEqual(listed.chats.map((c) => c.id).sort(), [...libById.keys()].sort());
  for (const c of listed.chats) {
    assert.equal(c.title, libById.get(c.id).title, `list_chats title of ${c.id}`);
    assert.equal(c.site, libById.get(c.id).site, `list_chats site of ${c.id}`);
    assert.equal(c.file, byId.get(c.id).file, `list_chats file of ${c.id}`);
  }
  for (const hostile of ["---", "CON", "yes", 'Plan: Q1 \u2028 roadmap \u{1F680} "quoted"']) {
    assert.ok(listed.chats.some((c) => c.title === hostile), `hostile title ${JSON.stringify(hostile)} survives`);
  }

  // 3b. get_chat by each stored id returns the file's body exactly.
  for (const [id, chat] of libById) {
    const got = await call("get_chat", { id, max_chars: 50000 });
    assert.notEqual(got.res.isError, true, `get_chat ${id}: ${got.texts[0]}`);
    const meta = JSON.parse(got.texts[0]);
    const text = fs.readFileSync(path.join(root, byId.get(id).file), "utf8");
    const body = bodyOf(text);
    assert.equal(got.texts[1], body, `get_chat body of ${id} equals the file`);
    assert.equal(meta.total_chars, body.length);
    assert.equal(meta.next_offset, undefined);
    assert.equal(meta.id, id);
    assert.equal(meta.title, chat.title, `get_chat title of ${id}`);
    assert.equal(meta.site, chat.site);
    assert.equal(meta.file, byId.get(id).file);
    assert.deepEqual(meta.tags, chat.tags);
    assert.equal(meta.pinned, chat.pinned === true);
    assert.equal(meta.url, chat.url);
    assert.equal(meta.messages, chat.messageCount);
    assert.equal(meta.folder, byId.get(id).folder);
    // The details get_chat reports are the writer's own front matter fields.
    const fields = M.frontMatterFields(chat, { folders: LIB.folders });
    for (const k of ["title", "site", "site_name", "url", "created", "updated", "messages", "folder", "tags", "pinned"]) {
      assert.deepEqual(meta[k], fields[k], `get_chat ${k} of ${id} equals the writer's front matter`);
    }
  }

  // 3c. search_chats finds known words, body and title, Latin and Chinese.
  const search = async (query) => {
    const got = await call("search_chats", { query, limit: 25 });
    assert.notEqual(got.res.isError, true, `search ${query}: ${got.texts[0]}`);
    if (got.texts[0].startsWith("No saved chats match")) return [];
    return JSON.parse(got.texts[0]).results;
  };
  const cases = [
    ["agencies", "chatgpt:6740c1f2-0000-4000-8000-000000000001", true],
    ["price table", "chatgpt:6740c1f2-0000-4000-8000-000000000001", false],
    ["Line three", "claude:9b1f", false],
    ["not front matter", "claude:9b1f", false],
    ["roadmap quoted", "gemini:abc123", true],
    ["世界", "gemini:abc123", false],
    ["Done", "deepseek:d-77", false],
    ["tags link", "notebooklm:nb-1", false],
  ];
  for (const [query, id, titleMatch] of cases) {
    const results = await search(query);
    assert.deepEqual(results.map((r) => r.id), [id], `search ${JSON.stringify(query)} finds ${id} only`);
    assert.equal(results[0].title_match, titleMatch, `title_match for ${JSON.stringify(query)}`);
    assert.equal(results[0].title, libById.get(id).title);
  }
  assert.deepEqual(await search("sourdough"), [], "a word in no chat finds nothing");

  // 4. Resync while the server runs: chat 1 renamed, the "yes" chat removed. Served without restart.
  const renamed = { ...LIB.chats[0], title: "Pricing for agencies, take 2", updatedAt: LIB.chats[0].updatedAt + 3600_000 };
  const kept = [renamed, ...LIB.chats.slice(2)];
  const second = await S.syncMemory(dir, opts(kept, NOW + 3600_000));
  assert.equal(second.result.ok, true, `resync ok (${second.result.error})`);
  let after;
  for (let i = 0; i < 50; i++) { // index.json is checked before every call; allow for coarse mtimes
    after = JSON.parse((await call("list_chats", { limit: 100 })).texts[0]);
    if (after.total === 4) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  assert.equal(after.total, 4, "the removed chat is gone");
  assert.equal(after.chats.find((c) => c.id === M.chatIdOf(renamed)).title, renamed.title, "the new title is served");
  const gone = await call("get_chat", { id: "claude:9b1f" });
  assert.equal(gone.res.isError, true, "get_chat on the removed id is an error");
  assert.ok(!fs.existsSync(path.join(root, byId.get("claude:9b1f").file)), "the writer deleted the removed chat's file");
  const index2 = JSON.parse(fs.readFileSync(path.join(root, M.INDEX_JSON_FILE), "utf8"));
  const e1 = index2.chats.find((e) => e.id === M.chatIdOf(renamed));
  const got1 = await call("get_chat", { id: e1.id });
  assert.equal(got1.texts[1], bodyOf(fs.readFileSync(path.join(root, e1.file), "utf8")), "the renamed chat's new body is served");
  assert.deepEqual(await search("yes"), [], "the removed chat is not searchable");

  // An idle resync writes nothing.
  const third = await S.syncMemory(dir, opts(kept, NOW + 7200_000));
  assert.equal(third.result.ok, true);
  assert.deepEqual(third.result.written, [], "idle resync writes nothing");
  assert.deepEqual(third.result.deleted, []);

  // The server refused no file the writer made, at start or after the resync.
  assert.match(log.text, /serving 5 chats .*\(0 index entries refused\)/);
  assert.match(log.text, /index\.json changed: now 4 chats \(.*, 0 skipped\)/);
  assert.doesNotMatch(log.text, /not serving/);
});

// Every file the writer imports must be in the workflow's sparse checkout, or CI fails on a
// missing module; this finds a new import locally before a CI run is spent on it. The workflow
// file is not in the CI checkout, so this runs only in a full clone.
const WORKFLOW = path.resolve(PKG, "..", "..", "..", ".github", "workflows", "threadkeep-mcp.yml");

function importClosure(entries) {
  const seen = new Set();
  const stack = [...entries];
  while (stack.length) {
    const f = stack.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    const src = fs.readFileSync(f, "utf8");
    for (const m of src.matchAll(/(?:import|export)\s[^;]*?from\s*["'](\.[^"']+)["']|import\s*\(\s*["'](\.[^"']+)["']\s*\)|import\s*["'](\.[^"']+)["']/g)) {
      stack.push(path.resolve(path.dirname(f), m[1] || m[2] || m[3]));
    }
  }
  return [...seen];
}

test("contract: the CI sparse checkout carries every file the writer imports, and writer changes trigger the workflow", { skip: (!HAVE_EXT || !fs.existsSync(WORKFLOW)) && "needs the extension source and the workflow file (full clone)" }, () => {
  const repo = path.resolve(PKG, "..", "..", "..");
  const yml = fs.readFileSync(WORKFLOW, "utf8");
  const blocks = [...yml.matchAll(/sparse-checkout: \|\n((?: {12}\S.*\n)+)/g)].map((m) => m[1].trim().split(/\n\s*/));
  assert.ok(blocks.length >= 1, "sparse-checkout lists found");
  const need = [...importClosure([SYNC_JS, FORMAT_JS]), path.join(FIX, "library.json"), path.join(FIX, "golden", "index.md")]
    .map((f) => path.relative(repo, f).split(path.sep).join("/"));
  for (const [i, list] of blocks.entries()) {
    for (const f of need) assert.ok(list.some((d) => f === d || f.startsWith(`${d}/`)), `sparse checkout ${i + 1} is missing ${f}`);
  }
  assert.match(yml, /- ventures\/browser-extensions\/threadkeep\/src\/memory\/\*\*/, "a writer change runs the workflow");
});
