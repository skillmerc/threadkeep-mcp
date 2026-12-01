// The import command: arguments, exit codes, exact output lines, repo
// detection, destination, dry run and the files it writes. Readers are fakes
// with hand-written sessions; no real transcript is read.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BIN } from "./helpers.mjs";
import { runImport, parseSince, EXIT, IMPORT_USAGE } from "../src/import/cli.js";
import { parseImportFile, importFileName } from "../src/import/file.js";
import { repoOf } from "../src/import/repo.js";
import { READERS } from "../src/import/readers.js";

const NOW = Date.parse("2026-11-30T12:00:00Z");
// The command shows paths with this computer's separator ("~\\Documents\\..." on Windows).
const INBOX_SHOWN = ["~", "Documents", "Threadkeep", ".threadkeep", "inbox"].join(path.sep);
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const DAY = 86400000;

function setup(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tk-import-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, "home");
  const tk = path.join(home, "Documents", "Threadkeep");
  fs.mkdirSync(path.join(tk, ".threadkeep"), { recursive: true });
  fs.writeFileSync(path.join(tk, ".threadkeep", "index.json"), "{}\n");
  const repoA = path.join(tmp, "code", "pricing-site");
  const repoB = path.join(tmp, "code", "other-app");
  for (const r of [repoA, repoB]) fs.mkdirSync(path.join(r, ".git", "objects"), { recursive: true });
  fs.mkdirSync(path.join(repoA, "web", "src"), { recursive: true });
  fs.mkdirSync(path.join(home, ".claude", "projects"), { recursive: true });
  return { tmp, home, tk, repoA, repoB, inbox: path.join(tk, ".threadkeep", "inbox") };
}

const key = () => "sk-" + "proj-" + "Zq9".repeat(10);
const iso = (ms) => new Date(ms).toISOString();

function fakeReader(env, extra = {}) {
  const sessions = [
    {
      id: "s1",
      title: "",
      cwd: path.join(env.repoA, "web", "src"),
      created: iso(NOW - 2 * DAY),
      updated: iso(NOW - DAY),
      toolVersion: "2.1.332",
      messages: [
        { role: "user", text: `Why is the price table broken? My key is ${key()}` },
        { role: "assistant", text: "The grid has one column too many.", tools: ["Read"] },
        { role: "assistant", text: "Fixed it.", tools: ["Edit", "Edit"] },
      ],
    },
    {
      id: "s2",
      title: "Deploy notes",
      cwd: env.repoA,
      created: iso(NOW - 3 * DAY),
      updated: iso(NOW - 3 * DAY),
      toolVersion: "2.1.332",
      messages: [
        { role: "user", text: "DB_PASSWORD=" + "hunter" + "2pass" },
        { role: "assistant", text: "Do not paste that here." },
      ],
    },
    { id: "s3", title: "empty", cwd: env.repoA, updated: iso(NOW - DAY), messages: [{ role: "user", text: "   " }] },
    { id: "s4", title: "old", cwd: env.repoA, updated: iso(NOW - 30 * DAY), messages: [{ role: "user", text: "old one" }] },
    { id: "s5", title: "Other repo", cwd: env.repoB, updated: iso(NOW - DAY), messages: [{ role: "user", text: "hello there" }] },
  ];
  return {
    "claude-code": {
      ...READERS["claude-code"],
      built: true,
      async scan() {
        return { sessions, total: sessions.length, unreadable: 0, version: "2.1.332" };
      },
      ...extra,
    },
  };
}

async function run(env, argv, opts = {}) {
  const lines = [];
  const code = await runImport(argv, {
    cwd: opts.cwd ?? env.repoA,
    home: env.home,
    now: NOW,
    readers: opts.readers ?? fakeReader(env),
    nodeVersion: opts.nodeVersion,
    write: (l) => lines.push(l),
  });
  return { code, lines };
}

test("writes one import file per session with messages, exact output lines", async (t) => {
  const env = setup(t);
  const r = await run(env, ["claude-code", "--project", "Pricing page redesign"]);
  assert.equal(r.code, EXIT.DONE);
  assert.deepEqual(r.lines, [
    "Threadkeep import: Claude Code, repo pricing-site, last 7 days",
    "  3 sessions found, 2 with messages, 1 empty (skipped)",
    "  2 sessions, 27 words kept (tool output and file contents left out)",
    "  2 secrets removed: 1 API key, 1 .env line",
    `Wrote 2 files to ${INBOX_SHOWN}`,
    "Next: open the Threadkeep library and press Review and import.",
    "The redaction is careful but not perfect. Open a file before you share it with anyone.",
  ]);
  const files = fs.readdirSync(env.inbox).sort();
  assert.deepEqual(files, [importFileName("claude-code:s1"), importFileName("claude-code:s2")].sort());
  const p = parseImportFile(fs.readFileSync(path.join(env.inbox, importFileName("claude-code:s1")), "utf8"));
  assert.equal(p.meta.id, "claude-code:s1");
  assert.equal(p.meta.site_name, "Claude Code");
  assert.equal(p.meta.project, "Pricing page redesign");
  assert.equal(p.meta.folder, "Claude Code");
  assert.equal(p.meta.repo, "pricing-site");
  assert.equal(p.meta.repo_id, repoOf(env.repoA).id);
  assert.equal(p.meta.redacted, 1);
  assert.equal(p.meta.title, "Why is the price table broken? My key is [secret removed]");
  assert.equal(p.meta.updated, "2026-11-29T12:00:00Z");
  assert.equal(p.messages.length, 2);
  assert.ok(!p.messages[1].text.includes("Used tools"), "tool notes are off by default");
  for (const f of files) assert.ok(!fs.readFileSync(path.join(env.inbox, f), "utf8").includes("Zq9Zq9"), "no secret reaches the disk");
  const again = await run(env, ["claude-code"]);
  assert.equal(again.code, EXIT.DONE);
  assert.equal(fs.readdirSync(env.inbox).length, 2, "a re-run overwrites the same files");
});

test("dry run writes nothing and lists what it would write", async (t) => {
  const env = setup(t);
  const r = await run(env, ["claude-code", "--dry-run"]);
  assert.equal(r.code, EXIT.DONE);
  assert.equal(fs.existsSync(env.inbox), false);
  assert.equal(r.lines[0], "Threadkeep import: Claude Code, repo pricing-site, last 7 days");
  assert.ok(r.lines.some((l) => l.includes(importFileName("claude-code:s2")) && l.includes('"Deploy notes"  2 messages, 7 words, 1 secret removed')));
  assert.equal(r.lines.at(-1), `Dry run: nothing was written. Without --dry-run this writes 2 files to ${INBOX_SHOWN}`);
});

test("folder options, tool notes, repo all, since and session filters", async (t) => {
  const env = setup(t);
  const read = (id) => parseImportFile(fs.readFileSync(path.join(env.inbox, importFileName(id)), "utf8"));
  assert.equal((await run(env, ["claude-code", "--folder", "repo", "--tool-notes"])).code, 0);
  assert.equal(read("claude-code:s1").meta.folder, "pricing-site");
  assert.ok(read("claude-code:s1").messages[1].text.endsWith("*Used tools: Read, Edit (3 calls)*"));
  assert.equal((await run(env, ["claude-code", "--no-folder"])).code, 0);
  assert.equal(read("claude-code:s1").meta.folder, "");
  assert.equal((await run(env, ["claude-code", "--folder", "Experiments"])).code, 0);
  assert.equal(read("claude-code:s1").meta.folder, "Experiments");
  const all = await run(env, ["claude-code", "--repo", "all", "--dry-run"]);
  assert.equal(all.lines[0], "Threadkeep import: Claude Code, all repos, last 7 days");
  assert.equal(all.lines[1], "  4 sessions found, 3 with messages, 1 empty (skipped)");
  const old = await run(env, ["claude-code", "--since", "2026-10-01", "--dry-run"]);
  assert.equal(old.lines[0], "Threadkeep import: Claude Code, repo pricing-site, since 2026-10-01");
  assert.equal(old.lines[1], "  4 sessions found, 3 with messages, 1 empty (skipped)");
  const other = await run(env, ["claude-code", "--repo", env.repoB, "--dry-run"]);
  assert.equal(other.lines[0], "Threadkeep import: Claude Code, repo other-app, last 7 days");
  const one = await run(env, ["claude-code", "--session", "s2", "--dry-run"]);
  assert.equal(one.lines[1], "  1 session found, 1 with messages, 0 empty (skipped)");
});

test("repo detection: nearest .git above the working folder, else the folder itself", (t) => {
  const env = setup(t);
  assert.equal(repoOf(path.join(env.repoA, "web", "src")).root, env.repoA);
  assert.equal(repoOf(path.join(env.repoA, "web", "src")).name, "pricing-site");
  assert.match(repoOf(env.repoA).id, /^[0-9a-f]{12}$/);
  assert.notEqual(repoOf(env.repoA).id, repoOf(env.repoB).id);
  const loose = path.join(env.tmp, "loose", "app");
  fs.mkdirSync(loose, { recursive: true });
  const fakeExists = (p) => p === path.join(env.repoA, ".git");
  assert.equal(repoOf(loose, { exists: fakeExists }).root, loose);
  assert.equal(repoOf("/gone/folder/app", { exists: () => false }).name, "app");
  assert.deepEqual(repoOf(""), { root: "", name: "", id: "" });
});

test("nothing found, tool missing, no Threadkeep folder, bad --dir", async (t) => {
  const env = setup(t);
  const none = await run(env, ["claude-code", "--since", "1h"]);
  assert.equal(none.code, EXIT.NOTHING);
  assert.deepEqual(none.lines, ["No Claude Code sessions in pricing-site from the last 1 hour. Try --since 30d or --repo all."]);
  const noneAll = await run(env, ["claude-code", "--since", "1h", "--repo", "all"]);
  assert.deepEqual(noneAll.lines, ["No Claude Code sessions from the last 1 hour. Try --since 30d."]);

  fs.rmSync(path.join(env.home, ".claude"), { recursive: true });
  const missing = await run(env, ["claude-code"]);
  assert.equal(missing.code, EXIT.NOTHING);
  assert.deepEqual(missing.lines, ["Claude Code keeps its sessions in ~/.claude/projects. That folder is not on this computer."]);

  fs.rmSync(env.tk, { recursive: true });
  const noDir = await run(env, ["claude-code"]);
  assert.equal(noDir.code, EXIT.CANNOT_WRITE);
  assert.deepEqual(noDir.lines, [
    "No Threadkeep folder found. Turn on the memory folder in Threadkeep, or pass --dir <folder>, or --out <folder> to write the files somewhere else.",
  ]);
  const badDir = await run(env, ["claude-code", "--dir", env.tmp]);
  assert.equal(badDir.code, EXIT.BAD_ARGS);
  assert.match(badDir.lines[0], /is not a Threadkeep folder \(it has no \.threadkeep\/index\.json\)/);
});

test("--out writes a plain folder of import files", async (t) => {
  const env = setup(t);
  const out = path.join(env.tmp, "for-firefox");
  const r = await run(env, ["claude-code", "--out", out]);
  assert.equal(r.code, EXIT.DONE);
  assert.equal(fs.readdirSync(out).length, 2);
  assert.equal(fs.existsSync(env.inbox), false);
});

test("format changed: more than half unreadable stops with exit 4", async (t) => {
  const env = setup(t);
  const readers = fakeReader(env, {
    async scan() {
      return { sessions: [], total: 3, unreadable: 2, version: "9.9.9" };
    },
  });
  const r = await run(env, ["claude-code"], { readers });
  assert.equal(r.code, EXIT.FORMAT);
  assert.deepEqual(r.lines, [
    "Claude Code changed its session format (version 9.9.9). 2 of 3 sessions could not be read. Update threadkeep-mcp; if it still fails, tell us from the help page.",
  ]);
});

test("Node too old for a SQLite reader", async (t) => {
  const env = setup(t);
  const readers = { opencode: { ...READERS.opencode, built: true } };
  const r = await run(env, ["opencode"], { readers, nodeVersion: "20.11.1" });
  assert.equal(r.code, EXIT.BAD_ARGS);
  assert.deepEqual(r.lines, ["opencode import needs Node 22.13 or newer (you have 20.11.1). Claude Code, Codex and Cursor work on Node 20."]);
});

test("cannot write: an inbox that points outside the Threadkeep folder", async (t) => {
  const env = setup(t);
  const outside = path.join(env.tmp, "outside");
  fs.mkdirSync(outside);
  try {
    fs.symlinkSync(outside, env.inbox, "dir");
  } catch {
    t.skip("no symlink rights");
    return;
  }
  const r = await run(env, ["claude-code"]);
  assert.equal(r.code, EXIT.CANNOT_WRITE);
  assert.match(r.lines.at(-1), new RegExp(`^Could not write to ${escapeRe(INBOX_SHOWN)}: the inbox folder points outside the Threadkeep folder\\.`));
  assert.deepEqual(fs.readdirSync(outside), []);
});

test("--since parsing", () => {
  assert.equal(parseSince("7d").label, "the last 7 days");
  assert.equal(parseSince("1d").label, "the last 1 day");
  assert.equal(parseSince("2w").ms, 14 * DAY);
  assert.equal(parseSince("2026-11-01").short, "since 2026-11-01");
  for (const bad of ["7", "0d", "2026-13-01", "yesterday"]) assert.throws(() => parseSince(bad));
});

// The real bin: exit codes and stderr only (stdout stays empty).
function bin(args, home) {
  const r = spawnSync(process.execPath, [BIN, "import", ...args], { encoding: "utf8", timeout: 15000, env: { ...process.env, HOME: home, USERPROFILE: home } });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

test("bin: usage errors exit 3, help exits 0, no sessions to read exit 2", (t) => {
  const env = setup(t);
  const cases = [
    [[], 3, /missing tool: claude-code, codex, cursor or opencode/],
    [["gemini"], 3, /unknown tool: gemini \(use claude-code, codex, cursor or opencode\)/],
    [["codex", "--write"], 3, /unknown argument: --write/],
    [["codex", "--dir"], 3, /--dir needs a value/],
    [["codex", "--folder", "x", "--no-folder"], 3, /use --folder or --no-folder, not both/],
    [["codex", "--since", "soon"], 3, /--since takes a time like 7d/],
    [["--help"], 0, /^Usage: threadkeep-mcp import <tool> \[options\]/],
  ];
  for (const [args, code, re] of cases) {
    const r = bin(args, env.home);
    assert.equal(r.code, code, `${args.join(" ")}: ${r.stderr}`);
    assert.equal(r.stdout, "");
    assert.match(r.stderr, re);
  }
  for (const [tool, label] of [["claude-code", "Claude Code"], ["codex", "Codex"], ["cursor", "Cursor"], ["opencode", "opencode"]]) {
    // A built reader finds no tool folder or no session in this home; a SQLite reader may need a newer Node.
    const r = bin([tool, "--dir", env.tk], env.home);
    assert.equal(r.stdout, "");
    const notBuilt = `${label} import: reader not built yet. Nothing was read or written.\n`;
    const noFolder = new RegExp(`^${label} keeps its sessions in ~/\\S+\\. That folder is not on this computer\\.\\n$`);
    const oldNode = new RegExp(`^${label} import needs Node 22\\.13 or newer \\(you have [0-9.]+\\)\\.`);
    if (r.code === 3) assert.match(r.stderr, oldNode);
    else {
      assert.equal(r.code, 2, r.stderr);
      assert.ok(r.stderr === notBuilt || noFolder.test(r.stderr) || r.stderr.startsWith(`No ${label} sessions in `), r.stderr);
    }
  }
  assert.equal(fs.existsSync(env.inbox), false);
  assert.ok(IMPORT_USAGE.includes("Exit codes: 0 done, 2 nothing found, 3 bad arguments, 4 format changed, 5 cannot write."));
});

test("a session file over the size cap is skipped with one line", async (t) => {
  const env = setup(t);
  const base = fakeReader(env)["claude-code"];
  const readers = {
    "claude-code": {
      ...base,
      async scan(a) {
        const r = await base.scan(a);
        return { ...r, skipped: { tooBig: 2 } };
      },
    },
  };
  const r = await run(env, ["claude-code", "--dry-run"], { readers });
  assert.equal(r.code, EXIT.DONE);
  assert.equal(r.lines[0], "Threadkeep import: Claude Code, repo pricing-site, last 7 days");
  assert.equal(r.lines[1], "  Skipped 2 sessions over 200 MB.");
  const one = { "claude-code": { ...base, async scan(a) { return { ...(await base.scan(a)), skipped: { tooBig: 1 } }; } } };
  const r1 = await run(env, ["claude-code", "--dry-run"], { readers: one });
  assert.equal(r1.lines[1], "  Skipped 1 session over 200 MB.");
});
