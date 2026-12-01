// Cursor reader: agent transcript files and Export Chat Markdown only. Keep
// and drop rules, since filter, broken lines, an unknown layout stopping with
// "format changed", redaction through the command. Every fixture is a small
// hand-written fake built at run time.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runImport, EXIT } from "../src/import/cli.js";
import { parseImportFile } from "../src/import/file.js";
import { openSource, readSourceLines, checkSource } from "../src/import/paths.js";
import { CURSOR_READER, parseCursorExport, parseCursorTime, userText, cwdFromSlug, CursorFormatChanged } from "../src/import/cursor.js";
import { READERS } from "../src/import/readers.js";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const key = () => "ghp_" + "Ab3".repeat(13);
const ID1 = "0a1b2c3d-1111-4111-8111-000000000001";
const ID2 = "0a1b2c3d-2222-4222-8222-000000000002";

function jsonl(records) {
  return records.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n";
}

const user = (text) => ({ role: "user", message: { content: [{ type: "text", text }] } });
const assistant = (...content) => ({ role: "assistant", message: { content } });

function setup(t, { broken = false } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tk-cursor-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, "home");
  const projects = path.join(home, ".cursor", "projects");
  const slug = "some-project-slug";
  const tdir = path.join(projects, slug, "agent-transcripts");
  fs.mkdirSync(path.join(tdir, ID1), { recursive: true });
  const recs = [
    user(`<timestamp>Saturday, Nov 29, 2026, 10:15 AM (UTC+2)</timestamp>\n<user_query>\nWhy is the login page blank? Token: ${key()}\n</user_query>`),
    assistant({ type: "text", text: "Let me look at the router." }, { type: "tool_use", name: "Read", input: { path: "/secret/file.ts" } }),
    assistant({ type: "tool_use", name: "Grep", input: { pattern: "login" } }),
    assistant({ type: "text", text: "The route was missing. Fixed." }),
    { type: "turn_ended", status: "completed" },
    user("<user_query>\nThanks, ship it.\n</user_query>"),
    user("<attached_files>\nfile body here\n</attached_files>"),
    assistant({ type: "text", text: "Done." }),
  ];
  if (broken) recs.splice(2, 0, "{oops");
  fs.writeFileSync(path.join(tdir, ID1, `${ID1}.jsonl`), jsonl(recs));
  const loose = path.join(tdir, `${ID2}.jsonl`);
  fs.writeFileSync(loose, jsonl([user("Plain question without wrapper."), assistant({ type: "text", text: "Plain answer." })]));
  // Files the reader must never open.
  fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
  fs.writeFileSync(path.join(home, ".cursor", "mcp.json"), "{}");
  fs.writeFileSync(path.join(projects, slug, "state.vscdb"), "not a database");
  return { tmp, home, projects, tdir, slug, loose };
}

function helpers(root, opened) {
  return {
    root,
    since: new Date(0),
    open: (f, o) => {
      opened?.push(path.resolve(root, f));
      return openSource(root, f, o);
    },
    lines: (f, o) => {
      opened?.push(path.resolve(root, f));
      return readSourceLines(root, f, o);
    },
    check: (f, o) => checkSource(root, f, o),
  };
}

test("registered as a built reader for ~/.cursor/projects", () => {
  assert.equal(READERS.cursor, CURSOR_READER);
  assert.equal(READERS.cursor.built, true);
  assert.equal(READERS.cursor.locate("/h"), path.join("/h", ".cursor", "projects"));
});

test("agent transcripts: typed user text and assistant text kept, tool steps and added blocks dropped", async (t) => {
  const env = setup(t);
  const opened = [];
  const scan = await CURSOR_READER.scan(helpers(env.projects, opened));
  assert.equal(scan.total, 2);
  assert.equal(scan.unreadable, 0);
  const s = scan.sessions.find((x) => x.id === ID1);
  assert.ok(s);
  assert.equal(s.created, "2026-11-29T08:15:00.000Z");
  assert.deepEqual(
    s.messages.map((m) => [m.role, m.text]),
    [
      ["user", `Why is the login page blank? Token: ${key()}`],
      ["assistant", "Let me look at the router."],
      ["assistant", ""],
      ["assistant", "The route was missing. Fixed."],
      ["user", "Thanks, ship it."],
      ["assistant", "Done."],
    ],
  );
  assert.deepEqual(s.messages[1].tools, ["Read"]);
  assert.deepEqual(s.messages[2].tools, ["Grep"]);
  const all = JSON.stringify(s.messages);
  for (const gone of ["timestamp", "user_query", "attached_files", "file body here", "/secret/file.ts", "pattern"]) assert.ok(!all.includes(gone), gone);
  const loose = scan.sessions.find((x) => x.id === ID2);
  assert.deepEqual(loose.messages, [
    { role: "user", text: "Plain question without wrapper." },
    { role: "assistant", text: "Plain answer." },
  ]);
  assert.ok(!opened.some((f) => /state\.vscdb|mcp\.json/.test(f)), "opened a file outside the transcripts");
  assert.ok(opened.every((f) => f.includes(`${path.sep}agent-transcripts${path.sep}`)));
});

test("broken lines are counted, not fatal", async (t) => {
  const env = setup(t, { broken: true });
  const scan = await CURSOR_READER.scan(helpers(env.projects));
  assert.equal(scan.unreadableLines, 1);
  assert.equal(scan.unreadable, 0);
  assert.equal(scan.sessions.length, 2);
});

test("since filter uses the newest of the turn times and the file time", async (t) => {
  const env = setup(t);
  const old = new Date("2026-09-01T00:00:00Z");
  fs.utimesSync(env.loose, old, old);
  const h = helpers(env.projects);
  h.since = new Date("2026-11-01T00:00:00Z");
  const scan = await CURSOR_READER.scan(h);
  assert.deepEqual(scan.sessions.map((s) => s.id), [ID1]);
});

test("an unknown transcript layout stops the command with format changed (exit 4)", async (t) => {
  const env = setup(t);
  fs.writeFileSync(env.loose, jsonl([{ speaker: "me", words: "hi" }, { speaker: "it", words: "hello" }]));
  fs.writeFileSync(path.join(env.tdir, "other.txt"), "user: hi\n");
  const scan = await CURSOR_READER.scan(helpers(env.projects));
  assert.equal(scan.unreadable, 2);
  assert.equal(scan.total, 3);
  const lines = [];
  const code = await runImport(["cursor", "--repo", "all", "--dry-run", "--out", path.join(env.tmp, "out")], {
    cwd: env.tmp,
    home: env.home,
    now: NOW,
    write: (l) => lines.push(l),
  });
  assert.equal(code, EXIT.FORMAT);
  assert.match(lines.join("\n"), /Cursor changed its session format \(version unknown\)\. 2 of 3 sessions could not be read\./);
  assert.equal(fs.existsSync(path.join(env.tmp, "out")), false);
});

test("the command writes Cursor import files with the token removed", async (t) => {
  const env = setup(t);
  const out = path.join(env.tmp, "out");
  const lines = [];
  const code = await runImport(["cursor", "--repo", "all", "--since", "2026-11-01", "--out", out], {
    cwd: env.tmp,
    home: env.home,
    now: NOW,
    write: (l) => lines.push(l),
  });
  assert.equal(code, EXIT.DONE, lines.join("\n"));
  assert.equal(lines[0], "Threadkeep import: Cursor, all repos, since 2026-11-01");
  assert.equal(lines[1], "  2 sessions found, 2 with messages, 0 empty (skipped)");
  assert.match(lines[3], /^  1 secret removed/);
  const files = fs.readdirSync(out).filter((f) => f.endsWith(".md"));
  assert.equal(files.length, 2);
  const texts = files.map((f) => fs.readFileSync(path.join(out, f), "utf8"));
  assert.ok(texts.every((x) => !x.includes(key())));
  const a = texts.map(parseImportFile).find((p) => p.meta.id === `cursor:${ID1}`);
  assert.equal(a.meta.site_name, "Cursor");
  assert.match(a.meta.title, /^Why is the login page blank\? Token: \[secret removed\]/);
  assert.deepEqual(
    a.messages.map((m) => m.role),
    ["user", "assistant", "user", "assistant"],
  );
  assert.equal(a.messages[1].text, "Let me look at the router.\n\nThe route was missing. Fixed.");
});

const EXPORT = () => `# Fix the signup form
_Exported on 11/29/2026 at 14:05:09 GMT+2 from Cursor (2.1.7)_

---

**User**

The signup form does not submit. Here is my env line:
STRIPE_SECRET=${"sk_" + "live_" + "Zz9".repeat(8)}

---

**Cursor**

Two fixes:

\`\`\`md
**User**
this line is inside a code block
\`\`\`

---

**User**

Works now.

---

**Cursor**

Good.
`;

test("Export Chat Markdown: title, version, turns, code fences kept whole", () => {
  const p = parseCursorExport(EXPORT());
  assert.equal(p.title, "Fix the signup form");
  assert.equal(p.version, "2.1.7");
  assert.equal(p.time, "2026-11-29T12:05:09.000Z");
  assert.deepEqual(
    p.messages.map((m) => m.role),
    ["user", "assistant", "user", "assistant"],
  );
  assert.match(p.messages[1].text, /^Two fixes:\n\n```md\n\*\*User\*\*\nthis line is inside a code block\n```$/);
  assert.equal(p.messages[3].text, "Good.");
  assert.throws(() => parseCursorExport("# Notes\n\nJust some notes.\n"), CursorFormatChanged);
});

test("--file imports an Export Chat file; a file of another kind exits 4", async (t) => {
  const env = setup(t);
  const md = path.join(env.tmp, "exports", "signup.md");
  fs.mkdirSync(path.dirname(md), { recursive: true });
  fs.writeFileSync(md, EXPORT());
  const out = path.join(env.tmp, "out");
  const lines = [];
  const code = await runImport(["cursor", "--file", md, "--out", out], { cwd: env.tmp, home: env.home, now: NOW, write: (l) => lines.push(l) });
  assert.equal(code, EXIT.DONE, lines.join("\n"));
  const files = fs.readdirSync(out).filter((f) => f.endsWith(".md"));
  assert.equal(files.length, 1);
  const text = fs.readFileSync(path.join(out, files[0]), "utf8");
  assert.ok(!text.includes("Zz9Zz9"));
  assert.match(text, /STRIPE_SECRET=\[secret removed\]/);
  const p = parseImportFile(text);
  assert.equal(p.meta.title, "Fix the signup form");
  assert.match(p.meta.id, /^cursor:export-[0-9a-f]{16}$/);
  assert.equal(p.meta.tool_version, "2.1.7");

  const notes = path.join(env.tmp, "exports", "notes.md");
  fs.writeFileSync(notes, "# Notes\n\nNothing here.\n");
  const lines2 = [];
  const code2 = await runImport(["cursor", "--file", notes, "--out", path.join(env.tmp, "out2")], { cwd: env.tmp, home: env.home, now: NOW, write: (l) => lines2.push(l) });
  assert.equal(code2, EXIT.FORMAT, lines2.join("\n"));
  assert.equal(fs.existsSync(path.join(env.tmp, "out2")), false);

  const lines3 = [];
  const code3 = await runImport(["codex", "--file", md], { cwd: env.tmp, home: env.home, now: NOW, write: (l) => lines3.push(l) });
  assert.equal(code3, EXIT.BAD_ARGS);
  assert.match(lines3[0], /--file works only with cursor/);
});

test("--file refuses a credential-named file", async (t) => {
  const env = setup(t);
  const bad = path.join(env.tmp, "auth.json");
  fs.writeFileSync(bad, "{}");
  const lines = [];
  const code = await runImport(["cursor", "--file", bad, "--out", path.join(env.tmp, "o")], { cwd: env.tmp, home: env.home, now: NOW, write: (l) => lines.push(l) });
  assert.equal(code, EXIT.FORMAT);
  assert.equal(fs.existsSync(path.join(env.tmp, "o")), false);
});

test("times and user text helpers", () => {
  assert.equal(parseCursorTime("Saturday, Nov 29, 2026, 12:05 AM (UTC-5)"), "2026-11-29T05:05:00.000Z");
  assert.equal(parseCursorTime("Monday, Dec 1, 2026, 12:30 PM"), "2026-12-01T12:30:00.000Z");
  assert.equal(parseCursorTime("no date"), "");
  assert.deepEqual(userText("<system_reminder>x</system_reminder>"), { text: "", time: "" });
  assert.deepEqual(userText("Hello <b>there</b>"), { text: "Hello <b>there</b>", time: "" });
});

test("project folder from the slug: only folders that exist, stat only", async () => {
  const dirs = new Set(["/Users", "/Users/kim", "/Users/kim/code", "/Users/kim/code/my-app", "/Users/kim/code/my", "/Users/kim/site.io"]);
  const stat = async (p) => {
    if (!dirs.has(p)) throw new Error("ENOENT");
    return { isDirectory: () => true };
  };
  assert.equal(await cwdFromSlug("Users-kim-code-my-app", { stat, sep: "/" }), "/Users/kim/code/my-app");
  assert.equal(await cwdFromSlug("Users-kim-site-io", { stat, sep: "/" }), "/Users/kim/site.io");
  assert.equal(await cwdFromSlug("Users-kim-gone", { stat, sep: "/" }), "");
  assert.equal(await cwdFromSlug("-Users-kim-code-my-app", { stat, sep: "/" }), "/Users/kim/code/my-app");
  // Windows layout: the slug starts with the drive letter; one without a drive stays empty.
  assert.equal(await cwdFromSlug("Users-kim-code-my-app", { stat, sep: "\\" }), "");
  const winDirs = new Set(["C:\\Users", "C:\\Users\\kim", "C:\\Users\\kim\\code", "C:\\Users\\kim\\code\\my-app", "C:\\Users\\kim\\site.io"]);
  const winStat = async (p) => {
    if (!winDirs.has(p)) throw new Error("ENOENT");
    return { isDirectory: () => true };
  };
  assert.equal(await cwdFromSlug("c-Users-kim-code-my-app", { stat: winStat, sep: "\\" }), "C:\\Users\\kim\\code\\my-app");
  assert.equal(await cwdFromSlug("C--Users-kim-site-io", { stat: winStat, sep: "\\" }), "C:\\Users\\kim\\site.io");
  assert.equal(await cwdFromSlug("d-Users-kim-code-my-app", { stat: winStat, sep: "\\" }), "");
  assert.equal(await cwdFromSlug("c-Users-kim-gone", { stat: winStat, sep: "\\" }), "");
  assert.equal(await cwdFromSlug("Users-kim-code-my-app", { stat, sep: ":" }), "");
});
