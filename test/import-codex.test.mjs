// Codex reader: both rollout layouts, keep and drop rules, sessions Codex
// copied in from other tools, since filter, broken lines, redaction through
// the command. Every fixture is a small hand-written fake built at run time.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { runImport, EXIT } from "../src/import/cli.js";
import { parseImportFile } from "../src/import/file.js";
import { openSource, readSourceLines, checkSource } from "../src/import/paths.js";
import { CODEX_READER, isInjected, ideRequest } from "../src/import/codex.js";
import { READERS } from "../src/import/readers.js";

const NOW = Date.parse("2026-11-30T12:00:00Z");
const key = () => "sk-" + "proj-" + "Qx7".repeat(10);

const ID_NEW = "019ecb6b-0000-7000-8000-000000000001";
const ID_OLD = "5a1b2c3d-0000-4000-8000-000000000002";
const ID_COPY = "019ecb6b-0000-7000-8000-000000000003";
const ID_OLDER = "019ecb6b-0000-7000-8000-000000000004";

function jsonl(records) {
  return records.map((r) => (typeof r === "string" ? r : JSON.stringify(r))).join("\n") + "\n";
}

function newLayout({ id, cwd, at = "2026-11-29T10:00:00.000Z", end = "2026-11-29T10:05:00.000Z", extra = [] }) {
  const w = (type, payload, timestamp = at) => ({ timestamp, type, payload });
  return [
    w("session_meta", { id, timestamp: at, cwd, originator: "codex_vscode", cli_version: "0.133.0", instructions: "be brief", source: "vscode" }),
    w("response_item", { type: "message", role: "developer", content: [{ type: "input_text", text: "Developer setup text." }] }),
    w("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: `<environment_context>\n  <cwd>${cwd}</cwd>\n</environment_context>` }] }),
    w("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "# AGENTS.md instructions for the repo\n\nUse tabs." }] }),
    w("turn_context", { cwd, model: "x" }),
    w("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: `Why does the build fail? My key is ${key()}` }] }),
    w("event_msg", { type: "user_message", message: "Why does the build fail? (copy)" }),
    w("response_item", { type: "reasoning", summary: [{ type: "summary_text", text: "Thinking hard." }] }),
    w("response_item", { type: "function_call", name: "shell", arguments: "{\"cmd\":\"ls\"}", call_id: "c1" }),
    w("response_item", { type: "function_call_output", call_id: "c1", output: "file contents here" }),
    w("event_msg", { type: "agent_message", message: "The config is missing. (copy)" }),
    w("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "The config is missing." }] }),
    w("response_item", { type: "message", role: "assistant", content: [{ type: "output_text", text: "Add it back." }] }),
    w("response_item", { type: "message", role: "user", content: [{ type: "input_text", text: "<heartbeat>tick</heartbeat>" }] }),
    w("response_item", { type: "web_search_call", action: { query: "x" } }),
    w("event_msg", { type: "token_count", info: null }),
    ...extra,
    w("event_msg", { type: "task_complete" }, end),
  ];
}

function oldLayout({ id, cwd }) {
  return [
    { id, timestamp: "2026-11-20T08:00:00.000Z", instructions: "be brief", git: { branch: "main" } },
    { record_type: "state" },
    { type: "message", role: "user", content: [{ type: "input_text", text: `<environment_context>\n<cwd>${cwd}</cwd>\n</environment_context>` }] },
    { type: "message", role: "user", content: [{ type: "input_text", text: "Rename the button." }, { type: "input_image", image_url: "data:image/png;base64,AAAA" }] },
    { type: "reasoning", id: "r1", summary: [], content: null, encrypted_content: "zz" },
    { type: "function_call", id: "f1", name: "shell", arguments: "{}", call_id: "c1" },
    { type: "function_call_output", call_id: "c1", output: "ok" },
    { record_type: "state" },
    { type: "message", role: "assistant", content: [{ type: "output_text", text: "Renamed it to Save." }] },
  ];
}

function setup(t, { withImports = true, broken = false } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tk-codex-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const home = path.join(tmp, "home");
  const codex = path.join(home, ".codex");
  const repo = path.join(tmp, "code", "build-tool");
  fs.mkdirSync(path.join(repo, ".git"), { recursive: true });
  const day = path.join(codex, "sessions", "2026", "11", "29");
  const oldDay = path.join(codex, "sessions", "2026", "11", "20");
  fs.mkdirSync(day, { recursive: true });
  fs.mkdirSync(oldDay, { recursive: true });
  const newRecs = newLayout({ id: ID_NEW, cwd: repo });
  if (broken) newRecs.splice(3, 0, "{not json", "");
  fs.writeFileSync(path.join(day, `rollout-2026-11-29T10-00-00-${ID_NEW}.jsonl`), jsonl(newRecs));
  fs.writeFileSync(path.join(oldDay, `rollout-2026-11-20T08-00-00-${ID_OLD}.jsonl`), jsonl(oldLayout({ id: ID_OLD, cwd: repo })));
  // A Claude Code session that Codex copied in.
  fs.writeFileSync(
    path.join(day, `rollout-2026-11-29T11-00-00-${ID_COPY}.jsonl`),
    jsonl(newLayout({ id: ID_COPY, cwd: repo, at: "2026-11-29T11:00:00.000Z", end: "2026-11-29T11:05:00.000Z" })),
  );
  // An older session for the since filter.
  const sept = path.join(codex, "sessions", "2026", "09", "01");
  fs.mkdirSync(sept, { recursive: true });
  fs.writeFileSync(
    path.join(sept, `rollout-2026-09-01T09-00-00-${ID_OLDER}.jsonl`),
    jsonl(newLayout({ id: ID_OLDER, cwd: repo, at: "2026-09-01T09:00:00.000Z", end: "2026-09-01T09:30:00.000Z" })),
  );
  if (withImports) {
    fs.writeFileSync(
      path.join(codex, "external_agent_session_imports.json"),
      JSON.stringify({ records: [{ source_path: "/elsewhere/x.jsonl", content_sha256: "ab".repeat(32), imported_thread_id: ID_COPY, imported_at: "2026-11-29T11:00:00Z" }] }),
    );
  }
  fs.writeFileSync(path.join(codex, "session_index.jsonl"), jsonl([{ id: ID_NEW, thread_name: "Fix the build", updated_at: "2026-11-29T10:05:00Z" }]));
  // Files the reader must never open.
  fs.writeFileSync(path.join(codex, "auth.json"), "{}");
  fs.writeFileSync(path.join(codex, "config.toml"), "");
  return { tmp, home, codex, repo };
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

test("registered as a built reader with ~/.codex as its folder", () => {
  assert.equal(READERS.codex, CODEX_READER);
  assert.equal(READERS.codex.built, true);
  assert.equal(READERS.codex.locate("/h"), path.join("/h", ".codex"));
});

test("current layout: keeps typed user turns and assistant text, drops the rest", async (t) => {
  const env = setup(t);
  const opened = [];
  const scan = await CODEX_READER.scan(helpers(env.codex, opened));
  const s = scan.sessions.find((x) => x.id === ID_NEW);
  assert.ok(s);
  assert.equal(s.title, "Fix the build");
  assert.equal(s.cwd, env.repo);
  assert.equal(s.toolVersion, "0.133.0");
  assert.equal(s.created, "2026-11-29T10:00:00.000Z");
  assert.equal(s.updated, "2026-11-29T10:05:00.000Z");
  assert.deepEqual(
    s.messages.map((m) => m.role),
    ["user", "assistant", "assistant"],
  );
  const all = s.messages.map((m) => m.text).join("\n");
  assert.match(all, /Why does the build fail\?/);
  assert.match(all, /The config is missing\.$/m);
  for (const gone of ["Developer setup", "environment_context", "AGENTS.md", "(copy)", "Thinking hard", "file contents here", "heartbeat", "\"cmd\""]) {
    assert.ok(!all.includes(gone), gone);
  }
  assert.equal(scan.version, "0.133.0");
  assert.equal(scan.unreadable, 0);
  assert.equal(scan.unreadableLines, 0);
  // Never opened a credential or settings file.
  assert.ok(!opened.some((f) => /auth\.json$|config\.toml$/.test(f)), "opened a denied file");
});

test("old layout without the wrapper: header id, cwd from the environment block, picture marker", async (t) => {
  const env = setup(t);
  const scan = await CODEX_READER.scan(helpers(env.codex));
  const s = scan.sessions.find((x) => x.id === ID_OLD);
  assert.ok(s);
  assert.equal(s.cwd, env.repo);
  assert.equal(s.title, "");
  assert.equal(s.toolVersion, "");
  assert.equal(s.created, "2026-11-20T08:00:00.000Z");
  assert.deepEqual(s.messages, [
    { role: "user", text: "Rename the button.\n\n[Picture]" },
    { role: "assistant", text: "Renamed it to Save." },
  ]);
});

test("sessions Codex copied in from other tools are skipped by id", async (t) => {
  const env = setup(t);
  const scan = await CODEX_READER.scan(helpers(env.codex));
  assert.ok(!scan.sessions.some((s) => s.id === ID_COPY));
  assert.equal(scan.skippedImported, 1);
  assert.equal(scan.total, 4);
  assert.match(scan.notes.join("\n"), /1 Codex session was copied in from other tools and skipped/);

  const env2 = setup(t, { withImports: false });
  const scan2 = await CODEX_READER.scan(helpers(env2.codex));
  assert.ok(scan2.sessions.some((s) => s.id === ID_COPY));
  assert.equal(scan2.skippedImported, 0);
});

test("since filter drops older sessions", async (t) => {
  const env = setup(t);
  const h = helpers(env.codex);
  h.since = new Date("2026-11-01T00:00:00Z");
  const scan = await CODEX_READER.scan(h);
  assert.deepEqual(scan.sessions.map((s) => s.id).sort(), [ID_NEW, ID_OLD].sort());
});

test("broken lines are counted, not fatal", async (t) => {
  const env = setup(t, { broken: true });
  const scan = await CODEX_READER.scan(helpers(env.codex));
  assert.equal(scan.unreadableLines, 1);
  assert.equal(scan.unreadable, 0);
  assert.ok(scan.sessions.some((s) => s.id === ID_NEW));
});

test("a rollout with no session header is an unreadable session (format changed)", async (t) => {
  const env = setup(t);
  const day = path.join(env.codex, "sessions", "2026", "11", "29");
  fs.writeFileSync(path.join(day, "rollout-2026-11-29T12-00-00-ffff.jsonl"), jsonl([{ kind: "something new" }, { kind: "else" }]));
  const scan = await CODEX_READER.scan(helpers(env.codex));
  assert.equal(scan.unreadable, 1);
  assert.equal(scan.total, 5);
});

test("compressed rollouts are read when Node can unpack them, else skipped and counted", async (t) => {
  const env = setup(t);
  const arch = path.join(env.codex, "archived_sessions");
  fs.mkdirSync(arch, { recursive: true });
  const id = "019ecb6b-0000-7000-8000-0000000000aa";
  const body = jsonl(newLayout({ id, cwd: env.repo }));
  if (typeof zlib.zstdCompressSync === "function") {
    fs.writeFileSync(path.join(arch, `rollout-2026-11-29T13-00-00-${id}.jsonl.zst`), zlib.zstdCompressSync(Buffer.from(body)));
    const scan = await CODEX_READER.scan(helpers(env.codex));
    const s = scan.sessions.find((x) => x.id === id);
    assert.ok(s, "zst session read");
    assert.equal(s.messages.length, 3);
    assert.equal(scan.skippedCompressed, 0);
    assert.equal(scan.archived, 1);
  } else {
    fs.writeFileSync(path.join(arch, `rollout-2026-11-29T13-00-00-${id}.jsonl.zst`), "not really zstd");
    const scan = await CODEX_READER.scan(helpers(env.codex));
    assert.equal(scan.skippedCompressed, 1);
    assert.match(scan.notes.join("\n"), /1 compressed Codex session \(\.zst\) skipped/);
  }
});

test("injected turn detection", () => {
  assert.equal(isInjected("  <environment_context>x"), true);
  assert.equal(isInjected("<user_instructions>x"), true);
  assert.equal(isInjected("# AGENTS.md instructions for x"), true);
  assert.equal(isInjected("Please read <environment_context> docs"), false);
  assert.equal(isInjected("Fix the bug"), false);
});

test("IDE context in front of a Codex request is left out, the request is kept", () => {
  const ide = "# Context from my IDE setup:\n\n## Active file: src/app.js\n\n## Open tabs:\n- app.js: src/app.js\n\n";
  assert.equal(ideRequest(ide + "## My request for Codex:\nAdd a dark mode toggle\n"), "Add a dark mode toggle");
  assert.equal(ideRequest(ide), "");
  assert.equal(ideRequest("Fix the bug"), "Fix the bug");
  assert.equal(ideRequest("Explain # Context from my IDE setup: in the docs"), "Explain # Context from my IDE setup: in the docs");
});

test("the command writes Codex import files with the key removed", async (t) => {
  const env = setup(t);
  const out = path.join(env.tmp, "out");
  const lines = [];
  const code = await runImport(["codex", "--repo", env.repo, "--since", "2026-11-01", "--out", out], {
    cwd: env.repo,
    home: env.home,
    now: NOW,
    write: (l) => lines.push(l),
  });
  assert.equal(code, EXIT.DONE, lines.join("\n"));
  assert.equal(lines[0], "Threadkeep import: Codex, repo build-tool, since 2026-11-01");
  assert.equal(lines[1], "  1 Codex session was copied in from other tools and skipped, so nothing is imported twice.");
  assert.equal(lines[2], "  2 sessions found, 2 with messages, 0 empty (skipped)");
  assert.match(lines[4], /^  1 secret removed/);
  const files = fs.readdirSync(out).filter((f) => f.endsWith(".md"));
  assert.equal(files.length, 2);
  const parsed = files.map((f) => parseImportFile(fs.readFileSync(path.join(out, f), "utf8")));
  const a = parsed.find((p) => p.meta.id === `codex:${ID_NEW}`);
  assert.ok(a);
  assert.equal(a.meta.site, "codex");
  assert.equal(a.meta.site_name, "Codex");
  assert.equal(a.meta.title, "Fix the build");
  assert.equal(a.meta.repo, "build-tool");
  assert.equal(a.meta.redacted, 1);
  assert.equal(a.messages.length, 2);
  assert.equal(a.messages[1].text, "The config is missing.\n\nAdd it back.");
  const text = fs.readFileSync(path.join(out, files.find((f) => fs.readFileSync(path.join(out, f), "utf8").includes(ID_NEW))), "utf8");
  assert.ok(!text.includes(key()));
  assert.match(text, /\[secret removed\]/);
});

// ---------- Codex 0.172.0: paginated history, forks, reverts, helper threads ----------
// Hand-written to the 0.172.0 rollout shape (codex-rs/history/src/rollout_payload.rs,
// codex-rs/protocol/src/protocol.rs SessionMeta at rust-v0.172.0): every line carries an
// "ordinal", session_meta has session_id, history_mode, history_base and
// subagent_history_start_ordinal. All content is made up.
const V172 = "0.172.0";
const T_A = "019f0a00-0000-7000-8000-00000000000a";
const R_A2 = "019f0a00-0000-7000-8000-0000000000a2";
const T_B = "019f0a00-0000-7000-8000-00000000000b";
const T_C = "019f0a00-0000-7000-8000-00000000000c";
const T_D = "019f0a00-0000-7000-8000-00000000000d";
const T_E = "019f0a00-0000-7000-8000-00000000000e";

function paged(meta, items, at = "2026-11-30T09:00:00.000Z") {
  const lines = [{ timestamp: at, ordinal: 0, type: "session_meta", payload: { session_id: meta.id, timestamp: at, cwd: "/work/shop", originator: "codex_cli_rs", cli_version: V172, source: "cli", model_provider: "openai", history_mode: "paginated", ...meta } }];
  items.forEach((it, i) => lines.push({ timestamp: it.ts || at, ordinal: i + 1, ...it.rec }));
  const text = lines.map((l) => JSON.stringify(l)).join("\n") + "\n";
  // Byte offset right after each line (what history_base.end_byte_offset addresses).
  const ends = [];
  let n = 0;
  for (const l of lines) ends.push((n += Buffer.byteLength(JSON.stringify(l), "utf8") + 1));
  return { text, ends };
}
const say = (role, text, extra = {}) => ({ rec: { type: "response_item", payload: { type: "message", role, content: [{ type: role === "user" ? "input_text" : "output_text", text, ...(role === "assistant" ? { annotations: [] } : {}) }], ...extra } } });

function setup172(t) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "tk-codex172-")));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const codex = path.join(tmp, ".codex");
  const day = path.join(codex, "sessions", "2026", "11", "30");
  fs.mkdirSync(day, { recursive: true });
  // Thread A, first rollout: two exchanges plus record types new in 0.17x.
  const a = paged({ id: T_A }, [
    { rec: { type: "turn_context", payload: { cwd: "/work/shop", model: "x" } } },
    say("user", "Add a coupon field to checkout."),
    { rec: { type: "world_state", payload: { cwd: "/work/shop" } } },
    say("assistant", "Planning the change.", { phase: "commentary", id: "msg_1" }),
    say("assistant", "The coupon field is in place.", { phase: "final_answer" }),
    say("user", "Now make it optional."),
    say("assistant", "It is optional now."),
  ]);
  fs.writeFileSync(path.join(day, `rollout-2026-11-30T09-00-00-${T_A}.jsonl`), a.text);
  // Thread A reverted after the first exchange: a new rollout id, the old file kept.
  const a2 = paged({ id: T_A, history_base: { thread_id: T_A, end_ordinal_exclusive: 6, end_byte_offset: a.ends[5] } }, [
    say("user", "Make it required instead."),
    { rec: { type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "See this." }, { type: "input_image", file_id: "file_123" }] } } },
    { rec: { type: "response_item", payload: { type: "agent_message", author: "/root", recipient: "/root/helper", content: [] } } },
    { rec: { type: "inter_agent_communication", payload: { author: "/root", recipient: "/root/helper", content: "internal" } } },
    { rec: { type: "token_usage_record", payload: { total: 1 } } },
    say("assistant", "It is required now.", { phase: "final_answer" }),
  ], "2026-11-30T09:30:00.000Z");
  fs.writeFileSync(path.join(day, `rollout-2026-11-30T09-30-00-${T_A}_${R_A2}.jsonl`), a2.text);
  // Thread B forked from A's current rollout, holding only its own turn.
  const b = paged({ id: T_B, forked_from_id: T_A, history_base: { thread_id: R_A2, end_ordinal_exclusive: 7, end_byte_offset: a2.ends[a2.ends.length - 1] } }, [
    say("user", "Try a discount banner instead."),
    say("assistant", "Banner added."),
  ], "2026-11-30T10:00:00.000Z");
  fs.writeFileSync(path.join(day, `rollout-2026-11-30T10-00-00-${T_B}.jsonl`), b.text);
  // A spawned helper thread: its first records are context copied from the parent.
  const c = paged({ id: T_C, parent_thread_id: T_A, source: { subagent: "thread_spawn" }, subagent_history_start_ordinal: 3 }, [
    say("user", "Add a coupon field to checkout."),
    say("assistant", "The coupon field is in place."),
    say("user", "Check the tests for the coupon field."),
    say("assistant", "Two tests cover it."),
  ], "2026-11-30T10:10:00.000Z");
  fs.writeFileSync(path.join(day, `rollout-2026-11-30T10-10-00-${T_C}.jsonl`), c.text);
  // A fork whose base file is gone.
  const d = paged({ id: T_D, history_base: { thread_id: "019f0a00-0000-7000-8000-0000000000ff", end_ordinal_exclusive: 4, end_byte_offset: 900 } }, [say("user", "Carry on."), say("assistant", "Carrying on.")], "2026-11-30T11:00:00.000Z");
  fs.writeFileSync(path.join(day, `rollout-2026-11-30T11-00-00-${T_D}.jsonl`), d.text);
  fs.writeFileSync(path.join(codex, "session_index.jsonl"), jsonl([{ id: T_A, thread_name: "Coupon field", updated_at: "2026-11-30T09:35:00Z" }]));
  fs.writeFileSync(
    path.join(codex, "external_agent_session_imports.json"),
    JSON.stringify({ records: [], detected_connector_records: [{ source_path: "/elsewhere/y.jsonl", connector_names: ["github"] }] }),
  );
  return { codex, day };
}

test(`Codex ${V172}: a reverted thread reads as one session, the kept prefix plus the new turns`, async (t) => {
  const env = setup172(t);
  const scan = await CODEX_READER.scan(helpers(env.codex));
  assert.equal(scan.version, V172);
  assert.equal(scan.unreadable, 0);
  assert.equal(scan.unreadableLines, 0);
  const a = scan.sessions.filter((s) => s.id === T_A);
  assert.equal(a.length, 1);
  assert.equal(a[0].title, "Coupon field");
  assert.equal(a[0].cwd, "/work/shop");
  assert.equal(a[0].toolVersion, V172);
  assert.deepEqual(a[0].messages, [
    { role: "user", text: "Add a coupon field to checkout." },
    { role: "assistant", text: "Planning the change." },
    { role: "assistant", text: "The coupon field is in place." },
    { role: "user", text: "Make it required instead." },
    { role: "user", text: "See this.\n\n[Picture]" },
    { role: "assistant", text: "It is required now." },
  ]);
  const all = a[0].messages.map((m) => m.text).join("\n");
  assert.ok(!all.includes("optional"), "a reverted turn came back");
  assert.ok(!all.includes("internal"), "inter-agent traffic was kept");
});

test(`Codex ${V172}: a fork gets its inherited turns, a helper thread drops its copied context`, async (t) => {
  const env = setup172(t);
  const scan = await CODEX_READER.scan(helpers(env.codex));
  const b = scan.sessions.find((s) => s.id === T_B);
  assert.deepEqual(b.messages.map((m) => m.text), [
    "Add a coupon field to checkout.",
    "Planning the change.",
    "The coupon field is in place.",
    "Make it required instead.",
    "See this.\n\n[Picture]",
    "It is required now.",
    "Try a discount banner instead.",
    "Banner added.",
  ]);
  const c = scan.sessions.find((s) => s.id === T_C);
  assert.deepEqual(c.messages, [
    { role: "user", text: "Check the tests for the coupon field." },
    { role: "assistant", text: "Two tests cover it." },
  ]);
  assert.equal(scan.sessions.length, 4);
  assert.equal(scan.total, 5);
});

test(`Codex ${V172}: a missing base file keeps the session's own turns and says so`, async (t) => {
  const env = setup172(t);
  const scan = await CODEX_READER.scan(helpers(env.codex));
  const d = scan.sessions.find((s) => s.id === T_D);
  assert.deepEqual(d.messages.map((m) => m.text), ["Carry on.", "Carrying on."]);
  assert.equal(scan.skipped.missingBase, 1);
  assert.match(scan.notes.join("\n"), /1 Codex session continues an earlier session whose file is gone/);
});

test(`Codex ${V172}: an unknown history_mode is a changed format, not a guess`, async (t) => {
  const env = setup172(t);
  const e = paged({ id: T_E, history_mode: "segmented" }, [say("user", "Hello."), say("assistant", "Hi.")], "2026-11-30T12:00:00.000Z");
  fs.writeFileSync(path.join(env.day, `rollout-2026-11-30T12-00-00-${T_E}.jsonl`), e.text);
  const scan = await CODEX_READER.scan(helpers(env.codex));
  assert.equal(scan.unreadable, 1);
  assert.ok(!scan.sessions.some((s) => s.id === T_E));
});

test(`Codex ${V172}: a compressed reverted rollout joins its base the same way`, async (t) => {
  if (typeof zlib.zstdCompressSync !== "function") return t.skip("this Node has no zstd");
  const env = setup172(t);
  const name = `rollout-2026-11-30T09-30-00-${T_A}_${R_A2}.jsonl`;
  const plain = path.join(env.day, name);
  fs.writeFileSync(plain + ".zst", zlib.zstdCompressSync(fs.readFileSync(plain)));
  fs.rmSync(plain);
  const scan = await CODEX_READER.scan(helpers(env.codex));
  const a = scan.sessions.find((s) => s.id === T_A);
  assert.equal(a.messages.at(-1).text, "It is required now.");
  assert.equal(a.messages.length, 6);
});
