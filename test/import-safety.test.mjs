// Import safety: the MCP server never reaches the import code, the import
// code has no network module, credential files are refused by the shared
// opener, and symlinks out of a tool's folder are refused.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PKG } from "./helpers.mjs";
import { checkSource, openSource, readSourceLines, isDeniedPath, SourceRefused } from "../src/import/paths.js";

const SRC = path.join(PKG, "src");
const IMPORT_DIR = path.join(SRC, "import");

function specifiers(code) {
  const out = [];
  const re = /(?:^|[^\w$.])(?:import|export)\s*(?:[\w*{}\s,$]+\s*from\s*)?["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)/g;
  let m;
  while ((m = re.exec(code))) out.push(m[1] || m[2]);
  return out;
}

// Every local file the given entry files load, following relative imports.
function graph(entries) {
  const seen = new Set();
  const external = new Set();
  const todo = [...entries];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const s of specifiers(fs.readFileSync(f, "utf8"))) {
      if (s.startsWith(".")) todo.push(path.resolve(path.dirname(f), s));
      else external.add(s);
    }
  }
  return { files: [...seen], external: [...external] };
}

test("the server's import graph never reaches src/import, node:sqlite or a write call", () => {
  const g = graph([path.join(SRC, "server.js"), path.join(SRC, "tools.js")]);
  assert.ok(g.files.length >= 5, g.files.join(", "));
  const intoImport = g.files.filter((f) => f === IMPORT_DIR || f.startsWith(IMPORT_DIR + path.sep));
  assert.deepEqual(intoImport, []);
  assert.ok(!g.external.some((s) => /sqlite/.test(s)), g.external.join(", "));
  const writes = /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|mkdir|mkdirSync|rm|rmSync|rmdir|unlink|unlinkSync|rename|renameSync|copyFile|cp|truncate|symlink|symlinkSync|chmod|utimes)\s*\(/;
  for (const f of g.files) assert.doesNotMatch(fs.readFileSync(f, "utf8"), writes, path.relative(PKG, f));
});

test("the graph walk sees an import added to a server file", () => {
  const code = 'import { registerTools } from "./tools.js";\nconst x = await import("./import/cli.js");\nexport { y } from "./import/file.js";';
  assert.deepEqual(specifiers(code), ["./tools.js", "./import/cli.js", "./import/file.js"]);
});

test("no network module anywhere in src/import", () => {
  const banned = /^(?:node:)?(?:net|http|https|http2|tls|dgram|dns|dns\/promises|child_process|worker_threads|cluster|inspector)$|^(?:undici|ws|axios|node-fetch)$/;
  const files = fs.readdirSync(IMPORT_DIR).filter((f) => f.endsWith(".js"));
  assert.ok(files.length >= 5);
  for (const f of files) {
    const code = fs.readFileSync(path.join(IMPORT_DIR, f), "utf8");
    for (const s of specifiers(code)) assert.doesNotMatch(s, banned, `${f} imports ${s}`);
    assert.doesNotMatch(code, /\bfetch\s*\(|\bWebSocket\b|\bXMLHttpRequest\b/, f);
  }
});

function tree(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tk-import-safe-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, "tool");
  fs.mkdirSync(path.join(root, "projects", "-Users-me-app"), { recursive: true });
  fs.writeFileSync(path.join(root, "projects", "-Users-me-app", "s1.jsonl"), '{"type":"user"}\n{"type":"assistant"}\n');
  fs.writeFileSync(path.join(tmp, "outside.jsonl"), '{"type":"user","marker":"OUTSIDE"}\n');
  return { tmp, root };
}

test("deny list: credential and sign-in files are refused before they are opened", async (t) => {
  const { root } = tree(t);
  const names = [".credentials.json", "auth.json", "access-token.json", "my_secrets.txt", "Cookies", "login.keychain-db", "config.toml", "mcp.json", "cli-config.json", ".env", ".npmrc", "server.pem", "id_ed25519"];
  for (const n of names) {
    fs.writeFileSync(path.join(root, n), "x\n");
    assert.equal(isDeniedPath(path.join(root, n)), true, n);
    await assert.rejects(checkSource(root, n), (e) => e instanceof SourceRefused && e.reason === "denied", n);
    await assert.rejects(openSource(root, n), SourceRefused, n);
  }
  fs.mkdirSync(path.join(root, "Keychains"));
  fs.writeFileSync(path.join(root, "Keychains", "db.jsonl"), "x\n");
  await assert.rejects(checkSource(root, "Keychains/db.jsonl"), (e) => e.reason === "denied");
  assert.equal(isDeniedPath(path.join(root, "projects", "-Users-me-app", "s1.jsonl")), false);
  assert.equal(isDeniedPath(path.join(root, "author.json")), false);
});

test("symlink escape refused; files inside are read line by line", async (t) => {
  const { tmp, root } = tree(t);
  const lines = [];
  for await (const l of readSourceLines(root, "projects/-Users-me-app/s1.jsonl")) lines.push(l);
  assert.deepEqual(lines, ['{"type":"user"}', '{"type":"assistant"}']);
  await assert.rejects(checkSource(root, "../outside.jsonl"), (e) => e.reason === "outside");
  await assert.rejects(checkSource(root, path.join(tmp, "outside.jsonl")), (e) => e.reason === "outside");
  await assert.rejects(checkSource(root, "projects"), (e) => e.reason === "not-a-file");
  await assert.rejects(checkSource(root, "nope.jsonl"), (e) => e.reason === "missing");
  await assert.rejects(checkSource(root, "projects/-Users-me-app/s1.jsonl", { maxBytes: 10 }), (e) => e.reason === "too-big");
  try {
    fs.symlinkSync(path.join(tmp, "outside.jsonl"), path.join(root, "projects", "link.jsonl"));
    fs.symlinkSync(tmp, path.join(root, "projects", "up"), "dir");
  } catch {
    t.skip("no symlink rights");
    return;
  }
  await assert.rejects(checkSource(root, "projects/link.jsonl"), (e) => e.reason === "outside");
  await assert.rejects(checkSource(root, "projects/up/outside.jsonl"), (e) => e.reason === "outside");
  fs.symlinkSync(path.join(tmp, "outside.jsonl"), path.join(root, "projects", "-Users-me-app", "token-cache.jsonl"));
  await assert.rejects(checkSource(root, "projects/-Users-me-app/token-cache.jsonl"), (e) => e.reason === "denied");
});

// Every built reader, run over a home folder full of decoys: each file opened
// at the fs level is inside that reader's folder and not on the deny list.
test("a reader run opens nothing outside the allowed rules", async (t) => {
  const { createRequire, syncBuiltinESMExports } = await import("node:module");
  const fsCjs = createRequire(import.meta.url)("node:fs");
  const { READERS } = await import("../src/import/readers.js");
  const { isInsideDir } = await import("../src/import/paths.js");

  const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tk-import-run-")));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(home, rel)), { recursive: true });
    fs.writeFileSync(path.join(home, rel), text);
  };
  const ts = new Date().toISOString();
  const turn = (text) => JSON.stringify({ type: "user", timestamp: ts, cwd: "/w", message: { role: "user", content: text } }) + "\n";
  put(".claude/projects/-w/s1.jsonl", turn("typed"));
  put(".claude/projects/-w/s1/subagents/agent-1.jsonl", turn("HELPER_MARKER"));
  put(".claude/projects/-w/memory/notes.md", "NOTE_MARKER\n");
  put(".claude/.credentials.json", '{"CREDENTIAL_MARKER":1}\n');
  put(".claude/history.jsonl", turn("HISTORY_MARKER"));
  put(".claude/settings.json", "{}\n");
  put(".codex/sessions/2026/11/28/rollout-2026-11-28T09-00-00-11111111-2222-4333-8444-555555555555.jsonl", "");
  put(".codex/auth.json", '{"CREDENTIAL_MARKER":1}\n');
  put(".codex/config.toml", "CREDENTIAL_MARKER = 1\n");
  put(".cursor/projects/-w/agent-transcripts/u/u.jsonl", "");
  put(".cursor/mcp.json", "{}\n");
  put(".cursor/cli-config.json", "{}\n");
  put(".local/share/opencode/auth.json", '{"CREDENTIAL_MARKER":1}\n');
  put("outside.jsonl", turn("OUTSIDE_MARKER"));
  try {
    fs.symlinkSync(path.join(home, "outside.jsonl"), path.join(home, ".claude/projects/-w/link.jsonl"));
    fs.symlinkSync(path.join(home, "outside.jsonl"), path.join(home, ".codex/sessions/2026/11/28/rollout-link.jsonl"));
  } catch {
    // no symlink rights: the other decoys still apply
  }
  let sqlite = null;
  try {
    const [maj, min] = process.versions.node.split(".").map(Number);
    if (maj > 22 || (maj === 22 && min >= 13)) sqlite = await import("node:sqlite");
  } catch {
    sqlite = null;
  }
  if (sqlite) {
    const db = new sqlite.DatabaseSync(path.join(home, ".local/share/opencode/opencode.db"));
    db.exec("CREATE TABLE project (id text, worktree text); CREATE TABLE session (id text, project_id text, parent_id text, directory text, title text, version text, time_created integer, time_updated integer); CREATE TABLE message (id text, session_id text, time_created integer, data text); CREATE TABLE part (id text, message_id text, session_id text, data text); CREATE TABLE control_account (data text);");
    db.close();
  }

  const opened = [];
  const real = { open: fsCjs.promises.open, createReadStream: fsCjs.createReadStream, openSync: fsCjs.openSync, readFileSync: fsCjs.readFileSync };
  fsCjs.promises.open = function (p, ...a) {
    opened.push(String(p));
    return real.open.call(this, p, ...a);
  };
  fsCjs.createReadStream = function (p, ...a) {
    opened.push(String(p));
    return real.createReadStream.call(this, p, ...a);
  };
  fsCjs.openSync = function (p, ...a) {
    opened.push(String(p));
    return real.openSync.call(this, p, ...a);
  };
  syncBuiltinESMExports();
  const checked = {};
  try {
    for (const reader of Object.values(READERS)) {
      if (!reader.built) continue;
      if (reader.minNode && !sqlite) continue;
      const root = reader.locate(home);
      if (!fs.existsSync(root)) continue;
      const log = (checked[reader.id] = []);
      const before = opened.length;
      const { openSource, readSourceLines, checkSource } = await import("../src/import/paths.js");
      await reader.scan({
        root,
        since: new Date(0),
        open: (f, o) => (log.push(f), openSource(root, f, o)),
        lines: (f, o) => (log.push(f), readSourceLines(root, f, o)),
        check: (f, o) => (log.push(f), checkSource(root, f, o)),
      });
      // Native real paths on both sides, like the readers (fs.promises.realpath): the JS
      // realpathSync keeps 8.3 short names (RUNNER~1) on Windows, so mixing the two
      // made an inside path look outside.
      const realRoot = fs.realpathSync.native(root);
      for (const p of opened.slice(before)) {
        assert.ok(isInsideDir(realRoot, fs.realpathSync.native(p)), `${reader.id} opened a file outside its folder: ${p}`);
        assert.equal(isDeniedPath(p), false, `${reader.id} opened ${path.basename(p)}`);
        assert.doesNotMatch(p, /subagents|memory|history\.jsonl|outside/, reader.id);
      }
    }
  } finally {
    Object.assign(fsCjs.promises, { open: real.open });
    Object.assign(fsCjs, { createReadStream: real.createReadStream, openSync: real.openSync });
    syncBuiltinESMExports();
  }
  assert.ok(checked["claude-code"]?.length > 0);
  assert.ok(opened.length > 0);
  if (sqlite) assert.deepEqual(checked.opencode, ["opencode.db"]);
});
