// opencode reader: a tiny SQLite database in the 1.1 layout is built at run
// time (hand-written fake rows), then read through the reader and the
// command. Covers keep and drop rules, titles, working folder, sub-sessions,
// since filter, broken rows, redaction, read-only use, the tables queried,
// and the "format changed" stop on a layout it does not know.
// Needs node:sqlite without a flag (Node 22.13 or newer); skipped otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { opencode, LAYOUT, NEWER } from "../src/import/opencode.js";
import { READERS } from "../src/import/readers.js";
import { runImport, EXIT } from "../src/import/cli.js";
import { checkSource, readSourceLines, openSource } from "../src/import/paths.js";
import { parseImportFile } from "../src/import/file.js";

let DatabaseSync = null;
try {
  const [maj, min] = process.versions.node.split(".").map(Number);
  if (maj > 22 || (maj === 22 && min >= 13)) ({ DatabaseSync } = await import("node:sqlite"));
} catch {
  DatabaseSync = null;
}
const skip = DatabaseSync ? false : "node:sqlite needs Node 22.13 or newer";

const T0 = Date.parse("2026-11-28T09:00:00.000Z");
const min = (n) => T0 + n * 60000;

const SCHEMA = `
CREATE TABLE project (id text PRIMARY KEY, worktree text NOT NULL, vcs text, name text, time_created integer, time_updated integer);
CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, parent_id text, slug text, directory text NOT NULL, title text NOT NULL, version text NOT NULL, share_url text, time_created integer NOT NULL, time_updated integer NOT NULL, time_archived integer);
CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer, time_updated integer, data text NOT NULL);
CREATE TABLE control_account (id text PRIMARY KEY, data text);
CREATE TABLE permission (id text PRIMARY KEY, data text);
`;

function home(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tk-oc-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, ".local", "share", "opencode");
  fs.mkdirSync(root, { recursive: true });
  fs.writeFileSync(path.join(root, "auth.json"), '{"CREDENTIAL_MARKER":"x"}\n');
  return { tmp, root, file: path.join(root, "opencode.db") };
}

function build(file, { schema = SCHEMA, rows = defaultRows() } = {}) {
  const db = new DatabaseSync(file);
  db.exec(schema);
  for (const [table, list] of Object.entries(rows)) {
    for (const r of list) {
      const keys = Object.keys(r);
      db.prepare(`INSERT INTO ${table} (${keys.join(",")}) VALUES (${keys.map(() => "?").join(",")})`).run(...keys.map((k) => r[k]));
    }
  }
  db.close();
}

const msg = (id, session_id, n, data) => ({ id, session_id, time_created: min(n), time_updated: min(n), data: typeof data === "string" ? data : JSON.stringify(data) });
const part = (id, message_id, session_id, data) => ({ id, message_id, session_id, time_created: T0, time_updated: T0, data: typeof data === "string" ? data : JSON.stringify(data) });

function defaultRows() {
  return {
    project: [{ id: "p1", worktree: "/work/app", vcs: "git", name: "app", time_created: T0, time_updated: T0 }],
    control_account: [{ id: "a1", data: "CREDENTIAL_MARKER" }],
    session: [
      { id: "ses_main", project_id: "p1", parent_id: null, slug: "s", directory: "/work/app", title: "Fix the  login form", version: "1.1.51", time_created: min(0), time_updated: min(9) },
      { id: "ses_sub", project_id: "p1", parent_id: "ses_main", slug: "s2", directory: "/work/app", title: "Helper task", version: "1.1.51", time_created: min(1), time_updated: min(2) },
      { id: "ses_old", project_id: "p1", parent_id: null, slug: "s3", directory: "", title: "Old work", version: "1.1.40", time_created: Date.parse("2026-10-01T00:00:00Z"), time_updated: Date.parse("2026-10-01T01:00:00Z") },
    ],
    message: [
      msg("msg_01", "ses_main", 0, { role: "user", time: { created: min(0) }, summary: { diffs: [] } }),
      msg("msg_02", "ses_main", 1, { role: "assistant", time: { created: min(1) }, modelID: "m" }),
      msg("msg_03", "ses_main", 2, { role: "assistant", time: { created: min(2) }, modelID: "m" }),
      msg("msg_04", "ses_main", 3, { role: "assistant", summary: true, time: { created: min(3) } }),
      msg("msg_05", "ses_main", 4, { role: "user", time: { created: min(4) } }),
      msg("msg_06", "ses_main", 5, "not json"),
      msg("msg_07", "ses_main", 6, { role: "system", time: { created: min(6) } }),
      msg("msg_08", "ses_main", 7, { role: "assistant", time: { created: min(7) } }),
      msg("msg_20", "ses_sub", 1, { role: "user" }),
      msg("msg_30", "ses_old", 0, { role: "user" }),
    ],
    part: [
      part("prt_01", "msg_01", "ses_main", { type: "text", text: "Please fix the login form" }),
      part("prt_02", "msg_01", "ses_main", { type: "text", text: "FILE_CONTENT_MARKER", synthetic: true }),
      part("prt_03", "msg_01", "ses_main", { type: "file", url: "file:///FILE_MARKER" }),
      part("prt_04", "msg_02", "ses_main", { type: "step-start" }),
      part("prt_05", "msg_02", "ses_main", { type: "reasoning", text: "REASONING_MARKER" }),
      part("prt_06", "msg_02", "ses_main", { type: "text", text: "I will look at the form." }),
      part("prt_07", "msg_02", "ses_main", { type: "tool", tool: "read", callID: "c1", state: { input: { path: "TOOL_INPUT_MARKER" }, output: "TOOL_OUTPUT_MARKER" } }),
      part("prt_08", "msg_02", "ses_main", { type: "step-finish", tokens: {} }),
      part("prt_09", "msg_03", "ses_main", { type: "tool", tool: "edit", callID: "c2", state: { output: "TOOL_OUTPUT_MARKER" } }),
      part("prt_10", "msg_03", "ses_main", { type: "patch", files: ["PATCH_MARKER"] }),
      part("prt_11", "msg_03", "ses_main", { type: "text", text: "Fixed: the button now submits." }),
      part("prt_12", "msg_04", "ses_main", { type: "text", text: "COMPACTION_SUMMARY_MARKER" }),
      part("prt_13", "msg_04", "ses_main", { type: "compaction" }),
      part("prt_14", "msg_05", "ses_main", { type: "text", text: "Now add a test" }),
      part("prt_15", "msg_05", "ses_main", { type: "text", text: "IGNORED_MARKER", ignored: true }),
      part("prt_16", "msg_05", "ses_main", "{broken"),
      part("prt_17", "msg_07", "ses_main", { type: "text", text: "SYSTEM_MARKER" }),
      part("prt_18", "msg_08", "ses_main", { type: "text", text: "Test added." }),
      part("prt_20", "msg_20", "ses_sub", { type: "text", text: "SUBSESSION_MARKER" }),
      part("prt_30", "msg_30", "ses_old", { type: "text", text: "old question" }),
    ],
  };
}

function ctx(root, since = new Date(0), extra = {}) {
  const log = [];
  return {
    log,
    ctx: {
      root,
      since,
      open: (f, o) => (log.push(["open", f]), openSource(root, f, o)),
      lines: (f, o) => (log.push(["lines", f]), readSourceLines(root, f, o)),
      check: (f, o) => (log.push(["check", f]), checkSource(root, f, o)),
      ...extra,
    },
  };
}

const sha = (f) => crypto.createHash("sha256").update(fs.readFileSync(f)).digest("hex");

test("keep and drop rules, title, working folder, sub-sessions", { skip }, async (t) => {
  const { root, file } = home(t);
  build(file);
  const { ctx: c } = ctx(root);
  const r = await opencode.scan(c);
  assert.equal(r.total, 2);
  assert.equal(r.unreadable, 0);
  assert.equal(r.unreadableLines, 2);
  assert.equal(r.skipped.subSessions, 1);
  assert.equal(r.version, "1.1.51");
  const s = r.sessions.find((x) => x.id === "ses_main");
  assert.equal(s.title, "Fix the login form");
  assert.equal(s.cwd, "/work/app");
  assert.equal(s.created, new Date(min(0)).toISOString());
  assert.equal(s.updated, new Date(min(9)).toISOString());
  assert.equal(s.toolVersion, "1.1.51");
  assert.deepEqual(s.messages, [
    { role: "user", text: "Please fix the login form" },
    { role: "assistant", text: "I will look at the form.", tools: ["read"] },
    { role: "assistant", text: "Fixed: the button now submits.", tools: ["edit"] },
    { role: "user", text: "Now add a test" },
    { role: "assistant", text: "Test added." },
  ]);
  // An empty directory falls back to the project's worktree.
  assert.equal(r.sessions.find((x) => x.id === "ses_old").cwd, "/work/app");
  const all = JSON.stringify(r);
  for (const m of ["FILE_CONTENT", "FILE_MARKER", "REASONING", "TOOL_INPUT", "TOOL_OUTPUT", "PATCH", "COMPACTION", "IGNORED", "SYSTEM_MARKER", "SUBSESSION", "CREDENTIAL"]) {
    assert.ok(!all.includes(m), m);
  }
});

test("read-only: only the four tables are queried, auth.json is never opened, the file is unchanged", { skip }, async (t) => {
  const { root, file } = home(t);
  build(file);
  const before = sha(file);
  const sql = [];
  let opened = null;
  const openDb = async (real) => {
    opened = real;
    const db = new DatabaseSync(real, { readOnly: true });
    return {
      prepare: (q) => (sql.push(q), db.prepare(q)),
      close: () => db.close(),
    };
  };
  const { ctx: c, log } = ctx(root, new Date(0), { openDb });
  await opencode.scan(c);
  // The reader opens the native real path (fs.promises.realpath); the JS realpathSync keeps 8.3 short names on Windows.
  assert.equal(opened, fs.realpathSync.native(file));
  assert.deepEqual(log, [["check", "opencode.db"]]);
  assert.ok(sql.length >= 5);
  const allowed = new Set([...Object.keys(LAYOUT), ...Object.keys(NEWER)]);
  for (const q of sql) {
    // The newer table is only counted by session, never read.
    if (/session_message/.test(q) && !/table_info/.test(q)) assert.match(q, /^SELECT session_id, count\(\*\) AS n FROM "session_message" GROUP BY session_id$/, q);
    const tables = [...q.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE|table_info)\s*\(?\s*"?([A-Za-z_]+)"?/gi)].map((m) => m[1]);
    assert.ok(tables.length > 0, q);
    for (const name of tables) assert.ok(allowed.has(name), `${name} in ${q}`);
    assert.doesNotMatch(q, /\b(?:INSERT|UPDATE|DELETE|DROP|CREATE|ALTER|ATTACH|REPLACE|VACUUM)\b|control_account|permission|auth|credential|share/i, q);
  }
  assert.equal(sha(file), before);
});

test("since: sessions last updated before the cutoff are left out", { skip }, async (t) => {
  const { root, file } = home(t);
  build(file);
  const { ctx: c } = ctx(root, new Date("2026-11-01T00:00:00Z"));
  const r = await opencode.scan(c);
  assert.deepEqual(r.sessions.map((s) => s.id), ["ses_main"]);
  assert.equal(r.skipped.older, 1);
});

test("the command: redaction of a key built from parts, files written, titles kept", { skip }, async (t) => {
  const { tmp, root, file } = home(t);
  const key = "ghp_" + "A1b2C3d4".repeat(5);
  const rows = defaultRows();
  rows.part.push(part("prt_19", "msg_08", "ses_main", { type: "text", text: `Use GITHUB_TOKEN=${key} in .env` }));
  rows.session[0].title = `Token ${key} setup`;
  build(file, { rows });
  const out = path.join(tmp, "out");
  const lines = [];
  const code = await runImport(["opencode", "--repo", "all", "--since", "2026-11-01", "--out", out], { home: tmp, cwd: tmp, write: (l) => lines.push(l), now: T0 });
  assert.equal(code, EXIT.DONE, lines.join("\n"));
  const files = fs.readdirSync(out);
  assert.equal(files.length, 1);
  const text = fs.readFileSync(path.join(out, files[0]), "utf8");
  assert.ok(!text.includes(key.slice(8)));
  const parsed = parseImportFile(text);
  assert.equal(parsed.meta.site, "opencode");
  assert.equal(parsed.meta.id, "opencode:ses_main");
  assert.ok(parsed.meta.redacted >= 2);
  assert.ok(parsed.meta.title.includes("[secret removed]"));
  assert.equal(parsed.messages.length, 4); // the two answers in a row are joined
  assert.ok(lines.some((l) => /secrets? removed/.test(l)));
});

test("format changed: an unknown layout stops with exit 4", { skip }, async (t) => {
  for (const [name, schema] of [
    ["no part table", SCHEMA.replace(/CREATE TABLE part [^;]*;/, "")],
    ["part without data", SCHEMA.replace("session_id text NOT NULL, time_created integer, time_updated integer, data text NOT NULL", "session_id text NOT NULL, body text")],
  ]) {
    const { tmp, root, file } = home(t);
    const rows = defaultRows();
    delete rows.part;
    build(file, { schema, rows });
    const { ctx: c } = ctx(root);
    const r = await opencode.scan(c);
    assert.ok(r.missing.length > 0, name);
    assert.equal(r.sessions.length, 0);
    assert.equal(r.unreadable, r.total);
    const lines = [];
    const code = await runImport(["opencode", "--repo", "all", "--out", path.join(tmp, "out")], { home: tmp, cwd: tmp, write: (l) => lines.push(l), now: T0 });
    assert.equal(code, EXIT.FORMAT, name);
    assert.match(lines[0], /^opencode changed its session format \(version unknown\)\. 3 of 3 sessions could not be read\./);
    assert.equal(fs.existsSync(path.join(tmp, "out")), false);
  }
});

test("registered as the opencode reader, Node 22.13 or newer", () => {
  assert.equal(READERS.opencode, opencode);
  assert.equal(opencode.built, true);
  assert.equal(opencode.minNode, "22.13.0");
  assert.equal(opencode.locate("/h"), path.join("/h", ".local", "share", "opencode"));
});

// ---------- opencode 1.19.6 ----------
// Tables and columns as in packages/core/src/session/sql.ts and project/sql.ts at
// v1.19.6 (github.com/anomalyco/opencode), part shapes as in
// packages/schema/src/v1/session.ts. Rows are made up.
const V1196 = "1.19.6";
const SCHEMA_1196 = `
CREATE TABLE project (id text PRIMARY KEY, worktree text NOT NULL, vcs text, name text, icon_url text, icon_url_override text, icon_color text, time_created integer NOT NULL, time_updated integer NOT NULL, time_initialized integer, sandboxes text NOT NULL, commands text);
CREATE TABLE project_directory (project_id text NOT NULL, directory text NOT NULL, type text, strategy text, time_created integer NOT NULL, PRIMARY KEY (project_id, directory));
CREATE TABLE session (id text PRIMARY KEY, project_id text NOT NULL, workspace_id text, parent_id text, slug text NOT NULL, directory text NOT NULL, path text, title text NOT NULL, version text NOT NULL, share_url text, summary_additions integer, summary_deletions integer, summary_files integer, summary_diffs text, metadata text, cost real NOT NULL DEFAULT 0, tokens_input integer NOT NULL DEFAULT 0, tokens_output integer NOT NULL DEFAULT 0, tokens_reasoning integer NOT NULL DEFAULT 0, tokens_cache_read integer NOT NULL DEFAULT 0, tokens_cache_write integer NOT NULL DEFAULT 0, revert text, permission text, agent text, model text, time_created integer NOT NULL, time_updated integer NOT NULL, time_compacting integer, time_archived integer);
CREATE TABLE message (id text PRIMARY KEY, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
CREATE INDEX message_session_time_created_id_idx ON message (session_id, time_created, id);
CREATE TABLE part (id text PRIMARY KEY, message_id text NOT NULL, session_id text NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
CREATE TABLE todo (session_id text NOT NULL, content text NOT NULL, status text NOT NULL, priority text NOT NULL, position integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, PRIMARY KEY (session_id, position));
CREATE TABLE session_message (id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL, seq integer NOT NULL, time_created integer NOT NULL, time_updated integer NOT NULL, data text NOT NULL);
CREATE TABLE session_input (id text PRIMARY KEY, session_id text NOT NULL, prompt text NOT NULL, delivery text NOT NULL, admitted_seq integer NOT NULL, promoted_seq integer, time_created integer NOT NULL);
CREATE TABLE session_context_epoch (session_id text PRIMARY KEY, baseline text NOT NULL, snapshot text NOT NULL, baseline_seq integer NOT NULL);
CREATE TABLE event (id text PRIMARY KEY, aggregate_id text NOT NULL, seq integer NOT NULL, type text NOT NULL, data text NOT NULL);
CREATE TABLE credential (id text PRIMARY KEY, data text);
`;

function rows1196() {
  const sess = (id, extra) => ({ id, project_id: "p1", workspace_id: null, parent_id: null, slug: id, directory: "/work/shop", path: "web", title: "t", version: V1196, cost: 0.12, tokens_input: 10, tokens_output: 5, metadata: "{}", model: JSON.stringify({ id: "m", providerID: "x" }), agent: "build", time_created: min(0), time_updated: min(9), ...extra });
  return {
    project: [{ id: "p1", worktree: "/work/shop", vcs: "git", name: "shop", time_created: T0, time_updated: T0, sandboxes: "[]", commands: null }],
    project_directory: [{ project_id: "p1", directory: "/work/shop", type: "main", strategy: null, time_created: T0 }],
    credential: [{ id: "c1", data: "CREDENTIAL_MARKER" }],
    session: [
      sess("ses_a", { title: "Coupon  field" }),
      sess("ses_child", { parent_id: "ses_a", title: "Explore task" }),
      sess("ses_v2", { title: "Newer table only" }),
      sess("ses_empty", { title: "Nothing yet" }),
    ],
    message: [
      msg("msg_a1", "ses_a", 0, { role: "user", time: { created: min(0) }, agent: "build", model: { providerID: "x", modelID: "m" } }),
      msg("msg_a2", "ses_a", 1, { role: "assistant", parentID: "msg_a1", time: { created: min(1), completed: min(2) }, modelID: "m", providerID: "x", mode: "build", agent: "build", path: { cwd: "/work/shop", root: "/work/shop" }, cost: 0, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } }),
      msg("msg_a3", "ses_a", 3, { role: "user", time: { created: min(3) } }),
      msg("msg_a4", "ses_a", 4, { role: "assistant", parentID: "msg_a3", summary: true, time: { created: min(4) } }),
      msg("msg_a5", "ses_a", 5, { role: "user", time: { created: min(5) } }),
      msg("msg_a6", "ses_a", 6, { role: "assistant", parentID: "msg_a5", time: { created: min(6) } }),
      msg("msg_c1", "ses_child", 1, { role: "user", time: { created: min(1) } }),
    ],
    part: [
      part("prt_a1", "msg_a1", "ses_a", { type: "text", text: "Add a coupon field to checkout.", time: { start: min(0) } }),
      part("prt_a2", "msg_a1", "ses_a", { type: "text", text: "FILE_CONTENT_MARKER", synthetic: true }),
      part("prt_a3", "msg_a2", "ses_a", { type: "step-start", snapshot: "abc" }),
      part("prt_a4", "msg_a2", "ses_a", { type: "reasoning", text: "REASONING_MARKER", time: { start: min(1) } }),
      part("prt_a5", "msg_a2", "ses_a", { type: "tool", tool: "edit", callID: "c1", state: { status: "completed", input: {}, output: "TOOL_OUTPUT_MARKER", title: "", metadata: {}, time: { start: min(1), end: min(1) } } }),
      part("prt_a6", "msg_a2", "ses_a", { type: "text", text: "The coupon field is in place.", metadata: { openai: { itemId: "i1" } }, time: { start: min(1), end: min(2) } }),
      part("prt_a7", "msg_a2", "ses_a", { type: "step-finish", reason: "stop", cost: 0, tokens: { input: 1, output: 1, reasoning: 0, cache: { read: 0, write: 0 } } }),
      part("prt_a8", "msg_a3", "ses_a", { type: "compaction", auto: true, overflow: false, tail_start_id: "msg_a3" }),
      part("prt_a9", "msg_a4", "ses_a", { type: "text", text: "COMPACTION_SUMMARY_MARKER" }),
      part("prt_b1", "msg_a5", "ses_a", { type: "text", text: "Make it required." }),
      part("prt_b2", "msg_a5", "ses_a", { type: "text", text: "IGNORED_MARKER", ignored: true }),
      part("prt_b3", "msg_a6", "ses_a", { type: "text", text: "It is required now." }),
      part("prt_c1", "msg_c1", "ses_child", { type: "text", text: "SUBSESSION_MARKER" }),
    ],
    session_message: [{ id: "sm_1", session_id: "ses_v2", type: "user", seq: 1, time_created: min(1), time_updated: min(1), data: JSON.stringify({ text: "V2_MARKER" }) }],
    session_input: [{ id: "si_1", session_id: "ses_v2", prompt: JSON.stringify({ text: "V2_MARKER" }), delivery: "queue", admitted_seq: 1, time_created: min(1) }],
  };
}

test(`opencode ${V1196}: the newer layout reads the same way`, { skip }, async (t) => {
  const { root, file } = home(t);
  build(file, { schema: SCHEMA_1196, rows: rows1196() });
  const { ctx: c } = ctx(root);
  const r = await opencode.scan(c);
  assert.equal(r.version, V1196);
  assert.equal(r.skipped.subSessions, 1);
  const a = r.sessions.find((s) => s.id === "ses_a");
  assert.equal(a.title, "Coupon field");
  assert.equal(a.cwd, "/work/shop");
  assert.equal(a.toolVersion, V1196);
  assert.deepEqual(a.messages, [
    { role: "user", text: "Add a coupon field to checkout." },
    { role: "assistant", text: "The coupon field is in place.", tools: ["edit"] },
    { role: "user", text: "Make it required." },
    { role: "assistant", text: "It is required now." },
  ]);
  const all = JSON.stringify(r.sessions);
  for (const m of ["FILE_CONTENT_MARKER", "REASONING_MARKER", "TOOL_OUTPUT_MARKER", "COMPACTION_SUMMARY_MARKER", "IGNORED_MARKER", "SUBSESSION_MARKER", "V2_MARKER", "CREDENTIAL_MARKER"]) assert.ok(!all.includes(m), m);
  // ses_empty has no turns anywhere: kept, empty. ses_v2 has turns only in the newer table: unreadable, not silently empty.
  assert.ok(r.sessions.some((s) => s.id === "ses_empty" && s.messages.length === 0));
  assert.ok(!r.sessions.some((s) => s.id === "ses_v2"));
  assert.equal(r.unreadable, 1);
  assert.equal(r.skipped.newerOnly, 1);
  assert.equal(r.total, 3);
});

test(`opencode ${V1196}: the 1.1 layout without the newer table still reads clean`, { skip }, async (t) => {
  const { root, file } = home(t);
  build(file);
  const { ctx: c } = ctx(root);
  const r = await opencode.scan(c);
  assert.equal(r.unreadable, 0);
  assert.equal(r.skipped.newerOnly, 0);
});
