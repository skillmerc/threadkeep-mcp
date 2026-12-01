// Claude Code reader: keep and drop rules, titles, wrapper tags, sidechains,
// working folder, since filter, broken lines, redaction, and that a run
// opens nothing but session files inside ~/.claude/projects.
// Every fixture is a small hand-written fake built at run time; no real
// transcript is in the repo, and secret-shaped strings are built from parts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { claudeCode, typedText, WRAPPER_TAGS } from "../src/import/claude-code.js";
import { READERS } from "../src/import/readers.js";
import { runImport, EXIT } from "../src/import/cli.js";
import { checkSource, readSourceLines, openSource, isDeniedPath, isInsideDir } from "../src/import/paths.js";
import { parseImportFile } from "../src/import/file.js";

const T0 = Date.parse("2026-11-28T09:00:00.000Z");
const at = (min) => new Date(T0 + min * 60000).toISOString();

const base = (extra) => ({ sessionId: "s", version: "2.1.330", cwd: "/work/app", isSidechain: false, userType: "external", ...extra });
const user = (content, extra = {}) => base({ type: "user", message: { role: "user", content }, ...extra });
const asst = (content, extra = {}) => base({ type: "assistant", message: { role: "assistant", model: "m", content }, ...extra });

function home(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tk-cc-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, ".claude", "projects");
  fs.mkdirSync(root, { recursive: true });
  return { tmp, root };
}

function writeSession(root, slug, id, records, { mtime } = {}) {
  fs.mkdirSync(path.join(root, slug), { recursive: true });
  const file = path.join(root, slug, `${id}.jsonl`);
  fs.writeFileSync(file, records.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n");
  if (mtime) fs.utimesSync(file, mtime / 1000, mtime / 1000);
  return file;
}

function ctx(root, since = new Date(0), log = []) {
  return {
    root,
    since,
    open: (f, o) => (log.push(["open", f]), openSource(root, f, o)),
    lines: (f, o) => (log.push(["lines", f]), readSourceLines(root, f, o)),
    check: (f, o) => (log.push(["check", f]), checkSource(root, f, o)),
  };
}

// One session holding every kind of record the keep rules must sort.
function mixedSession() {
  const tags = WRAPPER_TAGS.map((tag, i) => user(`<${tag}>made by the tool ${i}</${tag}>`, { timestamp: at(1) }));
  return [
    { type: "permission-mode", permissionMode: "default", sessionId: "s" },
    user("Please fix the login form", { timestamp: at(0), cwd: "/work/app" }),
    ...tags,
    user("hidden meta line", { isMeta: true, timestamp: at(1) }),
    user("This session is being continued from a previous conversation.", { isCompactSummary: true, timestamp: at(1) }),
    user("[Request interrupted by user for tool use]", { timestamp: at(1) }),
    user([{ type: "text", text: "[Request interrupted by user]" }], { timestamp: at(1) }),
    asst([{ type: "thinking", thinking: "THINKING_MARKER" }, { type: "text", text: "I will look at the form." }, { type: "tool_use", id: "t1", name: "Read", input: { file_path: "/work/app/TOOL_INPUT_MARKER" } }], { timestamp: at(2) }),
    user([{ type: "tool_result", tool_use_id: "t1", content: "TOOL_OUTPUT_MARKER" }], { timestamp: at(2), toolUseResult: { stdout: "TOOL_OUTPUT_MARKER" } }),
    asst([{ type: "tool_use", id: "t2", name: "Edit", input: { old_string: "TOOL_INPUT_MARKER" } }], { timestamp: at(3) }),
    asst([{ type: "text", text: "Fixed: the button now submits." }], { timestamp: at(3) }),
    asst([{ type: "text", text: "API Error: SYNTHETIC_MARKER" }], { timestamp: at(3), isApiErrorMessage: true, message: { role: "assistant", model: "<synthetic>", content: [{ type: "text", text: "SYNTHETIC_MARKER" }] } }),
    user("SIDECHAIN_MARKER from a helper", { isSidechain: true, timestamp: at(4) }),
    asst([{ type: "text", text: "SIDECHAIN_MARKER reply" }], { isSidechain: true, timestamp: at(4) }),
    user([{ type: "text", text: "Now add a test <system-reminder>REMINDER_MARKER</system-reminder>" }, { type: "image", source: { type: "base64", data: "aGVsbG8=" } }], { timestamp: at(5), cwd: "/work/app/sub" }),
    user("Look at this <pasted_content>one two three four</pasted_content> please", { timestamp: at(6) }),
    { type: "api-request", system: "SYSTEM_PROMPT_MARKER", tools: [{ name: "Bash", description: "TOOL_DEFINITION_MARKER" }], timestamp: at(6) },
    { type: "attachment", attachment: { content: "ATTACHMENT_MARKER" }, timestamp: at(6) },
    { type: "some-future-record", text: "FUTURE_MARKER", timestamp: at(6) },
    asst([{ type: "text", text: "Test added." }], { timestamp: at(7), version: "2.1.332" }),
    { type: "ai-title", aiTitle: "Old title", sessionId: "s" },
    { type: "ai-title", aiTitle: "Fix the login   form", sessionId: "s" },
  ];
}

test("keep and drop rules on one mixed session", async (t) => {
  const { root } = home(t);
  writeSession(root, "-work-app", "11111111-aaaa-4bbb-8ccc-000000000001", mixedSession());
  const r = await claudeCode.scan(ctx(root));
  assert.equal(r.total, 1);
  assert.equal(r.unreadable, 0);
  assert.equal(r.unreadableLines, 0);
  assert.equal(r.version, "2.1.332");
  assert.equal(r.sessions.length, 1);
  const s = r.sessions[0];
  assert.equal(s.id, "11111111-aaaa-4bbb-8ccc-000000000001");
  assert.equal(s.title, "Fix the login form");
  assert.equal(s.cwd, "/work/app");
  assert.equal(s.created, at(0));
  assert.equal(s.updated, at(7));
  assert.equal(s.toolVersion, "2.1.332");
  assert.deepEqual(s.messages, [
    { role: "user", text: "Please fix the login form" },
    { role: "assistant", text: "I will look at the form.", tools: ["Read"] },
    { role: "assistant", text: "", tools: ["Edit"] },
    { role: "assistant", text: "Fixed: the button now submits." },
    { role: "user", text: "Now add a test\n\n[Picture]" },
    { role: "user", text: "Look at this [Pasted text, about 4 words, not imported] please" },
    { role: "assistant", text: "Test added." },
  ]);
  const all = JSON.stringify(r);
  for (const marker of ["THINKING", "TOOL_INPUT", "TOOL_OUTPUT", "SYNTHETIC", "SIDECHAIN", "REMINDER", "SYSTEM_PROMPT", "TOOL_DEFINITION", "ATTACHMENT", "FUTURE", "made by the tool", "hidden meta", "continued from", "interrupted"]) {
    assert.ok(!all.includes(marker), marker);
  }
});

test("wrapper tags: a turn starting with one is dropped, a typed turn keeps its text", () => {
  for (const tag of WRAPPER_TAGS) {
    assert.equal(typedText(`<${tag}>x</${tag}>`), "", tag);
    assert.equal(typedText(`  <${tag}>\nx\n</${tag}>\nmore`), "", tag);
  }
  assert.equal(typedText("<div>my html question</div>"), "<div>my html question</div>");
  assert.equal(typedText("Why does <command-name> show up?"), "Why does <command-name> show up?");
  assert.equal(typedText("ok <system-reminder>a</system-reminder> then <system-reminder>b</system-reminder>"), "ok  then");
  assert.equal(typedText("[Request interrupted by user]"), "");
});

test("title: custom title wins, else the last ai-title, else the command uses the first typed line", async (t) => {
  const { tmp, root } = home(t);
  writeSession(root, "-a", "a", [user("first", { timestamp: at(0) }), { type: "ai-title", aiTitle: "Made up" }, { type: "custom-title", customTitle: "Mine" }]);
  writeSession(root, "-a", "b", [user("  The   first typed line, which is long enough to be cut somewhere after eighty characters for sure  ", { timestamp: at(0) }), asst([{ type: "text", text: "ok" }], { timestamp: at(1) })]);
  const r = await claudeCode.scan(ctx(root));
  const byId = Object.fromEntries(r.sessions.map((s) => [s.id, s]));
  assert.equal(byId.a.title, "Mine");
  assert.equal(byId.b.title, "");

  const out = path.join(tmp, "out");
  const code = await runImport(["claude-code", "--repo", "all", "--since", "2026-11-01", "--out", out, "--session", "b"], { home: tmp, cwd: tmp, write: () => {}, now: T0 });
  assert.equal(code, EXIT.DONE);
  const files = fs.readdirSync(out);
  assert.equal(files.length, 1);
  const parsed = parseImportFile(fs.readFileSync(path.join(out, files[0]), "utf8"));
  assert.equal(parsed.meta.title, "The first typed line, which is long enough to be cut somewhere after eighty characters for sure".slice(0, 80));
  assert.equal(parsed.meta.title.length, 80);
});

test("working folder: the first typed turn's, else the first one seen", async (t) => {
  const { root } = home(t);
  writeSession(root, "-x", "multi", [{ type: "system", cwd: "/early", timestamp: at(0) }, user("hi", { cwd: "/work/one", timestamp: at(1) }), user("again", { cwd: "/work/two", timestamp: at(2) })]);
  writeSession(root, "-x", "notyped", [{ type: "system", cwd: "/only/system", timestamp: at(0) }, asst([{ type: "text", text: "hello" }], { cwd: undefined, timestamp: at(1) })]);
  const r = await claudeCode.scan(ctx(root));
  const byId = Object.fromEntries(r.sessions.map((s) => [s.id, s]));
  assert.equal(byId.multi.cwd, "/work/one");
  assert.equal(byId.notyped.cwd, "/only/system");
});

test("since: files untouched since the cutoff are not read; the command filters on the last turn", async (t) => {
  const { tmp, root } = home(t);
  const old = Date.parse("2026-10-01T00:00:00Z");
  writeSession(root, "-a", "old", [user("old work", { timestamp: "2026-10-01T00:00:00.000Z" })], { mtime: old });
  writeSession(root, "-a", "new", [user("new work", { timestamp: at(0) })], { mtime: T0 });
  writeSession(root, "-a", "stale-turns", [user("touched later", { timestamp: "2026-10-02T00:00:00.000Z" })], { mtime: T0 });
  const log = [];
  const r = await claudeCode.scan(ctx(root, new Date("2026-11-01T00:00:00Z"), log));
  assert.deepEqual(r.sessions.map((s) => s.id).sort(), ["new", "stale-turns"]);
  assert.equal(r.skipped.older, 1);
  assert.ok(!log.some(([kind, f]) => kind === "lines" && f.includes("old")));

  const lines = [];
  const code = await runImport(["claude-code", "--repo", "all", "--since", "2026-11-01", "--out", path.join(tmp, "out"), "--dry-run"], { home: tmp, cwd: tmp, write: (l) => lines.push(l), now: T0 });
  assert.equal(code, EXIT.DONE);
  assert.equal(lines[1], "  1 session found, 1 with messages, 0 empty (skipped)");
});

test("broken lines are counted, not fatal; a file with no readable line is unreadable", async (t) => {
  const { tmp, root } = home(t);
  writeSession(root, "-a", "ok", [user("good line", { timestamp: at(0) }), '{"type":"user","message":', "not json", asst([{ type: "text", text: "still here" }], { timestamp: at(1) })]);
  writeSession(root, "-a", "bad", ["{{", "]]"]);
  writeSession(root, "-a", "fine", [user("another", { timestamp: at(0) })]);
  const r = await claudeCode.scan(ctx(root));
  assert.equal(r.total, 3);
  assert.equal(r.unreadable, 1);
  assert.equal(r.records, 7);
  assert.equal(r.unreadableLines, 4);
  const ok = r.sessions.find((s) => s.id === "ok");
  assert.deepEqual(ok.messages.map((m) => m.text), ["good line", "still here"]);

  const lines = [];
  const code = await runImport(["claude-code", "--repo", "all", "--since", "2026-11-01", "--out", path.join(tmp, "out")], { home: tmp, cwd: tmp, write: (l) => lines.push(l), now: T0 });
  assert.equal(code, EXIT.DONE);
  assert.equal(lines[0], "Claude Code changed its session format (version 2.1.330). 1 of 3 sessions could not be read. Update threadkeep-mcp; if it still fails, tell us from the help page.");
  assert.equal(fs.readdirSync(path.join(tmp, "out")).length, 2);
});

test("redaction: a key in a typed turn, an answer and the title never reaches the file", async (t) => {
  const { tmp, root } = home(t);
  const key = "sk-" + "ant-" + "api03-" + "Q".repeat(20) + "w".repeat(20) + "9".repeat(8);
  writeSession(root, "-a", "sec", [
    user(`my key is ${key} please use it`, { timestamp: at(0) }),
    asst([{ type: "text", text: "Set it like this:\n```\nexport ANTHROPIC_API_KEY=" + key + "\n```" }], { timestamp: at(1) }),
    { type: "ai-title", aiTitle: `Using ${key}` },
  ]);
  const out = path.join(tmp, "out");
  const lines = [];
  const code = await runImport(["claude-code", "--repo", "all", "--since", "2026-11-01", "--out", out], { home: tmp, cwd: tmp, write: (l) => lines.push(l), now: T0 });
  assert.equal(code, EXIT.DONE);
  const [name] = fs.readdirSync(out);
  const text = fs.readFileSync(path.join(out, name), "utf8");
  assert.ok(!text.includes(key.slice(12)));
  assert.ok(text.includes("[secret removed]"));
  assert.ok(text.includes("```\nexport ANTHROPIC_API_KEY=[secret removed]\n```"));
  const parsed = parseImportFile(text);
  assert.ok(parsed.meta.redacted >= 3, String(parsed.meta.redacted));
  assert.ok(lines.some((l) => /secrets? removed/.test(l)));
});

test("tool notes carry tool names only; the default leaves them out", async (t) => {
  const { tmp, root } = home(t);
  writeSession(root, "-a", "tools", mixedSession());
  for (const [flag, want] of [[[], false], [["--tool-notes"], true]]) {
    const out = path.join(tmp, `out${want}`);
    await runImport(["claude-code", "--repo", "all", "--since", "2026-11-01", "--out", out, ...flag], { home: tmp, cwd: tmp, write: () => {}, now: T0 });
    const text = fs.readFileSync(path.join(out, fs.readdirSync(out)[0]), "utf8");
    assert.equal(text.includes("*Used tools: Read, Edit (2 calls)*"), want);
    assert.ok(!text.includes("TOOL_INPUT_MARKER"));
  }
});

test("a reader run opens nothing outside the allowed rules", async (t) => {
  const { tmp, root } = home(t);
  const claude = path.dirname(root);
  writeSession(root, "-work-app", "main", [user("typed", { timestamp: at(0) })]);
  // What sits next to sessions and must never be opened.
  fs.writeFileSync(path.join(claude, ".credentials.json"), '{"CREDENTIAL_MARKER":1}\n');
  fs.writeFileSync(path.join(claude, "history.jsonl"), '{"display":"HISTORY_MARKER"}\n');
  fs.mkdirSync(path.join(root, "-work-app", "main", "subagents"), { recursive: true });
  fs.writeFileSync(path.join(root, "-work-app", "main", "subagents", "agent-1.jsonl"), JSON.stringify(user("HELPER_MARKER", { timestamp: at(0) })) + "\n");
  fs.mkdirSync(path.join(root, "-work-app", "main", "tool-results"), { recursive: true });
  fs.writeFileSync(path.join(root, "-work-app", "main", "tool-results", "r.jsonl"), '{"x":"TOOL_RESULT_MARKER"}\n');
  fs.mkdirSync(path.join(root, "-work-app", "memory"), { recursive: true });
  fs.writeFileSync(path.join(root, "-work-app", "memory", "notes.md"), "NOTE_MARKER\n");
  fs.writeFileSync(path.join(root, "-work-app", "sessions-index.json"), '{"INDEX_MARKER":1}\n');
  fs.writeFileSync(path.join(root, "-work-app", "token-cache.jsonl"), JSON.stringify(user("TOKEN_MARKER", { timestamp: at(0) })) + "\n");
  fs.writeFileSync(path.join(tmp, "outside.jsonl"), JSON.stringify(user("OUTSIDE_MARKER", { timestamp: at(0) })) + "\n");
  let symlinks = true;
  try {
    fs.symlinkSync(path.join(tmp, "outside.jsonl"), path.join(root, "-work-app", "link.jsonl"));
    fs.mkdirSync(path.join(tmp, "elsewhere"));
    fs.writeFileSync(path.join(tmp, "elsewhere", "x.jsonl"), JSON.stringify(user("ELSEWHERE_MARKER", { timestamp: at(0) })) + "\n");
    fs.symlinkSync(path.join(tmp, "elsewhere"), path.join(root, "-linked-folder"), "dir");
  } catch {
    symlinks = false;
  }

  const log = [];
  const r = await claudeCode.scan(ctx(root, new Date(0), log));
  assert.deepEqual(r.sessions.map((s) => s.id), ["main"]);
  assert.ok(log.length > 0);
  const realRoot = fs.realpathSync(root);
  for (const [, f] of log) {
    const abs = path.resolve(root, f);
    assert.ok(isInsideDir(realRoot, abs), f);
    assert.equal(path.relative(root, abs).split(path.sep).length, 2, f);
    assert.ok(f.endsWith(".jsonl"), f);
  }
  // Every file actually read passed the deny list and stayed inside.
  for (const [kind, f] of log.filter(([k]) => k === "lines")) {
    assert.equal(isDeniedPath(path.resolve(root, f)), false, `${kind} ${f}`);
    assert.ok(isInsideDir(realRoot, fs.realpathSync(path.resolve(root, f))), f);
  }
  const all = JSON.stringify(r);
  for (const m of ["CREDENTIAL", "HISTORY", "HELPER_MARKER", "TOOL_RESULT", "NOTE", "INDEX", "TOKEN", "OUTSIDE", "ELSEWHERE"]) assert.ok(!all.includes(m), m);
  if (symlinks) assert.ok(r.skipped.refused >= 1);
  assert.equal(r.unreadable, 0);
});

test("registered as the Claude Code reader", () => {
  assert.equal(READERS["claude-code"], claudeCode);
  assert.equal(claudeCode.built, true);
  assert.equal(claudeCode.locate("/h"), path.join("/h", ".claude", "projects"));
  assert.equal(claudeCode.minNode, undefined);
});
