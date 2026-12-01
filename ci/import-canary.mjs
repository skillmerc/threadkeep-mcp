// Threadkeep import canary (IMPORT-SPEC-3.1 section 7 "format churn"). GitHub Actions only:
// .github/workflows/threadkeep-import-canary.yml on main checks out threadkeep-3.1 and runs
//
//   node ci/import-canary.mjs fixtures   the four readers on their hand-written fixtures (the reader, file and
//                                        redact tests under the no-network preload), then the inbox round trip:
//                                        files written by src/import/file.js, read back by the extension's own
//                                        parser (threadkeep/src/library/import-inbox.js). Any drift fails the job.
//   node ci/import-canary.mjs versions   the format canary: asks the current public npm package of each tool
//                                        for its version (`npx -y <package>@latest --version`, in an empty home
//                                        with no keys, telemetry and updates off) and compares it with the
//                                        version the reader's fixtures were written against. A moved version is
//                                        a one-line warning, never a failure. No session is made, nothing signs
//                                        in, no tool is run against any account, and our own code makes no
//                                        network call (only npm fetches the package).
//
// Nothing here reads a real transcript: the fixtures are made up and live in the tests.
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
export const PKG = path.resolve(here, "..");
export const EXT_INBOX = path.resolve(PKG, "..", "threadkeep", "src", "library", "import-inbox.js");

// The versions each reader's fixtures were written against (the test file holds the same string; a test keeps
// them equal). Cursor's agent CLI is not published on npm and needs a sign-in, so only its file layouts are
// covered (agent transcripts and Export Chat Markdown); it is listed so the summary says so.
export const TESTED = Object.freeze({
  "claude-code": { label: "Claude Code", pkg: "@anthropic-ai/claude-code", version: "2.1.332", test: "import-claude-code.test.mjs" },
  codex: { label: "Codex", pkg: "@openai/codex", version: "0.172.0", test: "import-codex.test.mjs" },
  opencode: { label: "opencode", pkg: "opencode-ai", version: "1.19.6", test: "import-opencode.test.mjs" },
  cursor: { label: "Cursor", pkg: null, version: "", test: "import-cursor.test.mjs" },
});

// The test files the fixtures job runs: the four readers, the import file and the redactor.
export const FIXTURE_TESTS = Object.freeze(["import-claude-code.test.mjs", "import-codex.test.mjs", "import-cursor.test.mjs", "import-opencode.test.mjs", "import-file.test.mjs", "redact.test.mjs"]);

/** The first x.y.z version in a tool's --version output ("codex-cli 0.133.0" -> "0.133.0"), or "". */
export function versionOf(out) {
  const m = /(\d+)\.(\d+)\.(\d+)(?:[-+][0-9A-Za-z.-]+)?/.exec(String(out ?? ""));
  return m ? m[0] : "";
}

/** -1, 0 or 1, comparing the numeric x.y.z parts (a pre-release tag ranks below the plain release). */
export function compareVersions(a, b) {
  const parse = (v) => { const m = /^(\d+)\.(\d+)\.(\d+)(.*)$/.exec(String(v)); return m ? [+m[1], +m[2], +m[3], m[4] || ""] : null; };
  const x = parse(a), y = parse(b);
  if (!x || !y) throw new Error(`not a version: ${!x ? a : b}`);
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] < y[i] ? -1 : 1;
  if (x[3] === y[3]) return 0;
  if (!x[3]) return 1;
  if (!y[3]) return -1;
  return x[3] < y[3] ? -1 : 1;
}

/**
 * One line per tool from what was found: { tool, state, line }.
 * state: "same" (no line needed), "moved" (warning), "older", "unknown" (could not read it), "skipped".
 */
export function compareFound(found, tested = TESTED) {
  const out = [];
  for (const [tool, t] of Object.entries(tested)) {
    const f = found[tool] || {};
    if (!t.pkg) { out.push({ tool, state: "skipped", line: `${t.label}: not on npm and needs a sign-in, so only the file layouts in the tests are checked.` }); continue; }
    const v = versionOf(f.version);
    if (!v) { out.push({ tool, state: "unknown", line: `WARNING could not read the ${t.label} version (${f.error || "no version in the output"}). Check the ${t.label} reader by hand.` }); continue; }
    const c = compareVersions(v, t.version);
    if (c === 0) out.push({ tool, state: "same", line: `${t.label} ${v}: same as the reader's fixtures.` });
    else if (c > 0) out.push({ tool, state: "moved", line: `WARNING check the ${t.label} reader against ${v} (fixtures written for ${t.version}).` });
    else out.push({ tool, state: "older", line: `${t.label} ${v} is older than the fixtures (${t.version}); nothing to check.` });
  }
  return out;
}

// A clean environment for the tools: an empty home, no keys or tokens from the runner, telemetry and updates off.
export function cleanEnv(home, base = process.env) {
  const env = { PATH: base.PATH || "", HOME: home, USERPROFILE: home, TMPDIR: path.join(home, "tmp"), npm_config_cache: path.join(home, ".npm"), npm_config_update_notifier: "false", npm_config_fund: "false", npm_config_audit: "false", CI: "1", NO_COLOR: "1" };
  Object.assign(env, { DISABLE_AUTOUPDATER: "1", DISABLE_TELEMETRY: "1", DISABLE_ERROR_REPORTING: "1", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", OPENCODE_DISABLE_AUTOUPDATE: "1", OPENCODE_DISABLE_SHARE: "1" });
  return env;
}

/** Runs `npx -y <pkg>@latest --version` (falls back to `npm view <pkg> version`). run(cmd, args, opts) -> { status, stdout, stderr, error }. */
export function readVersion(pkg, { run = spawnSync, home } = {}) {
  const opts = { encoding: "utf8", timeout: 150000, env: cleanEnv(home), cwd: home, stdio: ["ignore", "pipe", "pipe"] };
  const a = run("npx", ["-y", `${pkg}@latest`, "--version"], opts);
  const v = versionOf(a?.stdout) || versionOf(a?.stderr);
  if (a && a.status === 0 && v) return { version: v, how: "ran --version" };
  const b = run("npm", ["view", pkg, "version"], opts);
  const w = versionOf(b?.stdout);
  if (b && b.status === 0 && w) return { version: w, how: "npm view (the --version run failed)" };
  const why = String(a?.error?.message || a?.stderr || b?.stderr || `exit ${a?.status}`).split("\n").find((l) => l.trim()) || "no answer";
  return { version: "", error: why.trim().slice(0, 160) };
}

export function versionsJob({ run = spawnSync, log = console.log, tested = TESTED } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "tk-canary-home-"));
  fs.mkdirSync(path.join(home, "tmp"), { recursive: true });
  const found = {};
  try {
    for (const [tool, t] of Object.entries(tested)) {
      if (!t.pkg) continue;
      found[tool] = readVersion(t.pkg, { run, home });
      log(`${t.label} (${t.pkg}): ${found[tool].version || "(none)"}${found[tool].how ? `, ${found[tool].how}` : ""}`);
    }
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
  const lines = compareFound(found, tested);
  for (const l of lines) log(l.line);
  return { found, lines, warnings: lines.filter((l) => l.state === "moved" || l.state === "unknown").length };
}

// ---------- fixtures job ----------

/** Made-up sessions, one per tool, shaped like a reader's output plus the command's fields (no real data). */
export function sampleSessions() {
  const s = (site, siteName, id, title, project, repo, msgs, extra = {}) => ({ id: `${site}:${id}`, site, siteName, title, project, folder: "", repo, repoId: "0a1b2c3d4e5f", created: "2026-11-28T09:00:00Z", updated: "2026-11-28T09:40:00Z", toolVersion: TESTED[site]?.version || "", redacted: 0, messages: msgs, ...extra });
  const m = (role, text) => ({ role, text });
  return [
    s("claude-code", "Claude Code", "5f0c2a8e-1111-4000-8000-000000000001", "Annual toggle on the pricing page", "Pricing page redesign", "pricing-site", [m("user", "Make the annual toggle default to on and show 2 months free."), m("assistant", "Done: the toggle starts on annual.\n\n## You\nThat heading stays inside this message."), m("assistant", "The badge reads \"2 months free\".")], { redacted: 2 }),
    s("codex", "Codex", "019a0000-0000-7000-8000-000000000002", "Booking form validation", "Harbor Dental website", "harbor-dental", [m("user", "Check the phone field on the new patient form."), m("assistant", "It now accepts spaces and a leading +.")]),
    s("cursor", "Cursor", "c0ffee00-0000-4000-8000-000000000003", "Opening hours table", "Harbor Dental website", "harbor-dental", [m("user", "Turn the opening hours into a table."), m("assistant", "Weekdays 8 to 5, Saturday 9 to 1, in a two-column table.")]),
    s("opencode", "opencode", "ses_thesis0004", "Chapter 3 figure captions", "Thesis, chapter 3", "thesis", [m("user", "Write captions for the two survey charts."), m("assistant", "Figure 3.1: trust scores by team type. Figure 3.2: answers per week.")]),
  ];
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/** Writer -> extension parser for every sample session. Returns a list of drift lines (empty when all agree). */
export async function roundTrip({ writer, extension, sessions = sampleSessions() } = {}) {
  const drift = [];
  if (!same([...writer.KEYS], [...extension.IMPORT_KEYS])) drift.push(`front matter keys differ: writer ${writer.KEYS.join(",")} / extension ${extension.IMPORT_KEYS.join(",")}`);
  if (writer.IMPORT_FORMAT !== extension.IMPORT_FORMAT) drift.push(`format number differs: writer ${writer.IMPORT_FORMAT} / extension ${extension.IMPORT_FORMAT}`);
  if (!same([...writer.INBOX_DIR], [...extension.INBOX_DIR])) drift.push(`inbox folder differs: ${writer.INBOX_DIR.join("/")} / ${extension.INBOX_DIR.join("/")}`);
  if (!same([...writer.ROLES], [...extension.ROLES])) drift.push(`roles differ: ${writer.ROLES} / ${extension.ROLES}`);
  for (const sess of sessions) {
    let built;
    try { built = writer.buildImportFile(sess); } catch (e) { drift.push(`${sess.site}: the writer refused the sample (${e.message})`); continue; }
    let ext, own;
    try { ext = extension.parseImportFile(built.text); } catch (e) { drift.push(`${sess.site}: the extension could not parse the writer's file (${e.kind || ""} ${e.message})`); continue; }
    try { own = writer.parseImportFile(built.text); } catch (e) { drift.push(`${sess.site}: the writer could not parse its own file (${e.message})`); continue; }
    const want = built.messages.map((x) => ({ role: x.role, text: x.text }));
    const got = ext.messages.map((x) => ({ role: x.role, text: x.text }));
    if (!same(got, want)) drift.push(`${sess.site}: messages differ after the round trip (${got.length} read, ${want.length} written)`);
    const ownMsgs = (own.messages || []).map((x) => ({ role: x.role, text: x.text }));
    if (!same(ownMsgs, want)) drift.push(`${sess.site}: the writer's own parser reads different messages`);
    for (const [k, v] of Object.entries({ id: sess.id, site: sess.site, site_name: sess.siteName, title: sess.title, project: sess.project, repo: sess.repo, messages: want.length, redacted: sess.redacted, tool_version: sess.toolVersion })) {
      if (ext.meta[k] !== v) drift.push(`${sess.site}: ${k} reads ${JSON.stringify(ext.meta[k])}, written ${JSON.stringify(v)}`);
    }
    if (built.name !== `${sess.site}-${built.name.slice(sess.site.length + 1)}` || !/^[a-z-]+-[0-9a-f]{12}\.md$/.test(built.name)) drift.push(`${sess.site}: file name ${built.name} is not <site>-<12 hex>.md`);
  }
  return drift;
}

export function readerLabels(readers) { return Object.fromEntries(Object.entries(readers).map(([k, r]) => [k, r.label])); }

export async function fixturesJob({ log = console.log, runTests = true } = {}) {
  let failed = 0;
  if (runTests) {
    const preload = `--import=${pathToFileURL(path.join(PKG, "test", "no-network.mjs")).href}`;
    const env = { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, preload].filter(Boolean).join(" ") };
    const r = spawnSync(process.execPath, ["--test", "--test-concurrency=1", ...FIXTURE_TESTS.map((f) => path.join("test", f))], { cwd: PKG, env, stdio: "inherit" });
    log(`reader fixture tests: exit ${r.status}`);
    if (r.status !== 0) failed++;
  }
  const writer = await import(pathToFileURL(path.join(PKG, "src", "import", "file.js")).href);
  const extension = await import(pathToFileURL(EXT_INBOX).href);
  const { READERS } = await import(pathToFileURL(path.join(PKG, "src", "import", "readers.js")).href);
  const drift = await roundTrip({ writer, extension });
  const labels = readerLabels(READERS);
  if (!same(labels, { ...extension.TOOL_NAMES })) drift.push(`tool names differ: readers ${JSON.stringify(labels)} / extension ${JSON.stringify(extension.TOOL_NAMES)}`);
  for (const d of drift) log(`DRIFT ${d}`);
  log(`inbox round trip: ${sampleSessions().length} sessions, ${drift.length} drift lines`);
  if (drift.length) failed++;
  return failed;
}

async function main(mode) {
  const summary = [];
  const log = (s) => { console.log(s); summary.push(s); };
  let code = 0;
  if (mode === "fixtures" || mode === "all") code = (await fixturesJob({ log })) ? 1 : 0;
  if (mode === "versions" || mode === "all") versionsJob({ log });
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### Import canary (${mode})\n\n` + summary.map((l) => `- ${l}`).join("\n") + "\n");
  process.exit(code);
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const mode = process.argv[2] || "all";
  if (!["fixtures", "versions", "all"].includes(mode)) { console.error("usage: node ci/import-canary.mjs fixtures|versions|all"); process.exit(3); }
  main(mode).catch((e) => { console.error(`canary error: ${e?.stack || e}`); process.exit(1); });
}
