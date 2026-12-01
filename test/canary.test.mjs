// The import canary (ci/import-canary.mjs): version reading and comparison, the warning lines (a moved version
// warns, never fails), the clean environment the tools run in, the fallback to npm view, and the inbox round
// trip catching drift between the writer and the extension's parser. No tool is run: the runner is a fake.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PKG } from "./helpers.mjs";
import { TESTED, FIXTURE_TESTS, versionOf, compareVersions, compareFound, cleanEnv, readVersion, versionsJob, roundTrip, sampleSessions, readerLabels, EXT_INBOX } from "../ci/import-canary.mjs";
import * as writer from "../src/import/file.js";
import { READERS } from "../src/import/readers.js";

test("versionOf finds the version in each tool's --version output", () => {
  assert.equal(versionOf("2.1.332 (Claude Code)\n"), "2.1.332");
  assert.equal(versionOf("codex-cli 0.133.0"), "0.133.0");
  assert.equal(versionOf("1.1.51"), "1.1.51");
  assert.equal(versionOf("0.140.0-alpha.3"), "0.140.0-alpha.3");
  assert.equal(versionOf("command not found"), "");
  assert.equal(versionOf(undefined), "");
});

test("compareVersions orders by number, not by text", () => {
  assert.equal(compareVersions("2.1.332", "2.1.332"), 0);
  assert.equal(compareVersions("2.1.400", "2.1.332"), 1);
  assert.equal(compareVersions("2.10.0", "2.9.9"), 1);
  assert.equal(compareVersions("0.99.0", "0.133.0"), -1);
  assert.equal(compareVersions("1.0.0-beta.1", "1.0.0"), -1);
  assert.equal(compareVersions("1.0.0", "1.0.0-beta.1"), 1);
  assert.throws(() => compareVersions("x", "1.0.0"));
});

test("a moved version is a one-line warning naming the tool and the version", () => {
  const lines = compareFound({ "claude-code": { version: "2.1.400" }, codex: { version: TESTED.codex.version }, opencode: { version: "", error: "npx failed" } });
  const by = Object.fromEntries(lines.map((l) => [l.tool, l]));
  assert.equal(by["claude-code"].state, "moved");
  assert.equal(by["claude-code"].line, `WARNING check the Claude Code reader against 2.1.400 (fixtures written for ${TESTED["claude-code"].version}).`);
  assert.equal(by.codex.state, "same");
  assert.equal(by.opencode.state, "unknown");
  assert.match(by.opencode.line, /^WARNING could not read the opencode version \(npx failed\)/);
  assert.equal(by.cursor.state, "skipped");
  for (const l of lines) assert.equal(l.line.includes("\n"), false);
});

test("an older version than the fixtures is not a warning", () => {
  const [l] = compareFound({ codex: { version: "0.47.0" } }, { codex: TESTED.codex });
  assert.equal(l.state, "older");
  assert.equal(l.line.startsWith("WARNING"), false);
});

test("each tested version is the one the reader's own fixtures use", () => {
  for (const [tool, t] of Object.entries(TESTED)) {
    assert.ok(fs.existsSync(path.join(PKG, "test", t.test)), `${tool}: ${t.test} exists`);
    if (t.version) assert.ok(fs.readFileSync(path.join(PKG, "test", t.test), "utf8").includes(`"${t.version}"`), `${tool}: ${t.version} is in ${t.test}`);
  }
  assert.deepEqual(Object.keys(TESTED).sort(), Object.keys(READERS).sort());
  for (const f of FIXTURE_TESTS) assert.ok(fs.existsSync(path.join(PKG, "test", f)), f);
});

test("the tools run with an empty home and none of the runner's keys", () => {
  const env = cleanEnv("/tmp/h", { PATH: "/usr/bin", GITHUB_TOKEN: "x", ANTHROPIC_API_KEY: "x", OPENAI_API_KEY: "x", HOME: "/home/runner" });
  assert.equal(env.HOME, "/tmp/h");
  assert.equal(env.PATH, "/usr/bin");
  for (const k of ["GITHUB_TOKEN", "ANTHROPIC_API_KEY", "OPENAI_API_KEY"]) assert.equal(k in env, false, k);
  assert.equal(env.DISABLE_AUTOUPDATER, "1");
  assert.equal(env.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC, "1");
});

test("readVersion runs only --version, and falls back to npm view", () => {
  const calls = [];
  const ok = readVersion("@openai/codex", { home: "/tmp/h", run: (cmd, args) => { calls.push([cmd, ...args]); return { status: 0, stdout: "codex-cli 0.140.0\n", stderr: "" }; } });
  assert.deepEqual(ok, { version: "0.140.0", how: "ran --version" });
  assert.deepEqual(calls, [["npx", "-y", "@openai/codex@latest", "--version"]]);
  const calls2 = [];
  const fb = readVersion("opencode-ai", { home: "/tmp/h", run: (cmd, args) => { calls2.push(cmd); return cmd === "npx" ? { status: 1, stdout: "", stderr: "boom" } : { status: 0, stdout: "1.2.0\n" }; } });
  assert.equal(fb.version, "1.2.0");
  assert.deepEqual(calls2, ["npx", "npm"]);
  const bad = readVersion("opencode-ai", { home: "/tmp/h", run: () => ({ status: 1, stdout: "", stderr: "E404 not found\nmore" }) });
  assert.equal(bad.version, "");
  assert.equal(bad.error, "E404 not found");
});

test("versionsJob counts warnings and never asks Cursor", () => {
  const asked = [];
  const out = versionsJob({ log: () => {}, run: (cmd, args) => { asked.push(args.join(" ")); return { status: 0, stdout: /claude-code/.test(args.join(" ")) ? "9.0.0" : "" }; } });
  assert.equal(asked.some((a) => /cursor/i.test(a)), false);
  assert.equal(out.lines.find((l) => l.tool === "claude-code").state, "moved");
  assert.equal(out.warnings, 3); // claude-code moved, codex and opencode unknown
});

// The extension source is not in the public repo: skip there, as the contract test does, but fail in HQ CI (CI set).
const HAVE_EXT_INBOX = fs.existsSync(EXT_INBOX);
const skipRoundTrip = !HAVE_EXT_INBOX && !process.env.CI && "extension source not next to this package";

test("the inbox round trip agrees for every tool, and catches drift", { skip: skipRoundTrip }, async () => {
  const extension = await import(pathToFileURL(EXT_INBOX).href);
  assert.deepEqual(await roundTrip({ writer, extension }), []);
  assert.deepEqual(sampleSessions().map((s) => s.site).sort(), Object.keys(READERS).sort());
  assert.deepEqual(readerLabels(READERS), { ...extension.TOOL_NAMES });
  // A parser that drops the last message, and one with a key list out of order.
  const lossy = { ...extension, parseImportFile: (t) => { const r = extension.parseImportFile(t); return { ...r, messages: r.messages.slice(0, -1) }; } };
  const d1 = await roundTrip({ writer, extension: lossy });
  assert.equal(d1.length >= 4, true);
  assert.match(d1[0], /messages differ/);
  const keys = [...extension.IMPORT_KEYS]; [keys[1], keys[2]] = [keys[2], keys[1]];
  const d2 = await roundTrip({ writer, extension: { ...extension, IMPORT_KEYS: keys } });
  assert.match(d2[0], /^front matter keys differ/);
});
