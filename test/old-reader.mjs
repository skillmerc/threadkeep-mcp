// Old reader check (plans/threadkeep-3/SPEC.md 7.3, build plan row 26): people still on the published
// threadkeep-mcp 0.1.x must keep reading a folder written by Threadkeep 3.0 (memory format 1.1).
//
// 1. Builds a 3.0 folder in a temp dir with the real extension sync code (src/memory/sync.js planSync and
//    applySync, with a projects list) over the fs-backed handle in test/fs-handle.mjs: chats in two
//    projects (<Project>/chats/), chats in folders inside those projects (<Project>/chats/<Folder>/,
//    Threadkeep 3.0.1, plans/threadkeep-3/NESTING-3.0.md), chats in no project (<site dir>/), Brief.md
//    files, a notes/ file and non-ASCII titles and project and folder names.
// 2. Runs the PUBLISHED servers from npm (npx -y threadkeep-mcp@0.1.0, then @0.2.0) over stdio and speaks MCP JSON-RPC:
//    initialize, tools/list, list_chats page by page, get_chat for every id (every part), search_chats
//    for one known word. Every chat in index.json must be listed and readable, and the server must not
//    fail or exit on the added index keys.
//    The published 0.2.0 and the local server also get list_projects, get_project (by id and by name;
//    a project's chats must include the chats in its folders), get_note and list_chats with a project filter.
// 3. Runs the same calls against the local server in this folder.
//
// Usage: node test/old-reader.mjs              (needs network for npx the first time)
//        OLD_READER_SKIP_NPM=1 node test/old-reader.mjs   (local server only)
//        OLD_READER_SPECS="threadkeep-mcp@0.1.0,threadkeep-mcp@0.2.0" (the default) picks the published versions
// Exits 1 on any failure and prints a short summary either way.
// Internal only: it imports the extension's src/memory/sync.js from ../../threadkeep, which the public repo does not
// have, so there it stops with ERR_MODULE_NOT_FOUND. npm test does not run it (it runs only test/*.test.mjs).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { FsDirHandle } from "./fs-handle.mjs";
import * as S from "../../threadkeep/src/memory/sync.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(here, "..");
const OLD_SPECS = (process.env.OLD_READER_SPECS || process.env.OLD_READER_SPEC || "threadkeep-mcp@0.1.0,threadkeep-mcp@0.2.0").split(",").map((x) => x.trim()).filter(Boolean);
const REQ_TIMEOUT = 60_000;

const failures = [];
const notes = [];
const check = (ok, msg) => { if (!ok) failures.push(msg); return ok; };

// ---------- 1. the 3.0 folder ----------
const NOW = Date.parse("2026-11-29T10:00:00Z");
const H = 3_600_000;
const folders = [
  { id: "f1", name: "Clients", kind: "project", parentId: null, createdAt: NOW - 90 * H },
  { id: "f2", name: "Acme", kind: "folder", parentId: "f1", createdAt: NOW - 89 * H },
  { id: "f3", name: "Café Recherche 研究", kind: "project", parentId: null, createdAt: NOW - 80 * H },
  { id: "f4", name: "Loose ends", parentId: null, createdAt: NOW - 70 * H },
  { id: "f5", name: "Sources été", kind: "folder", parentId: "f3", createdAt: NOW - 60 * H },
];
const projects = [
  { id: "f1", name: "Clients", brief: { goal: "Win the Acme work.", decided: "- Price at 20 a seat", open: "- Logo?" }, briefUpdatedAt: NOW - 2 * H },
  { id: "f3", name: "Café Recherche 研究", brief: { goal: "Écrire la note de synthèse sur 東京.", decided: "- Ship in March", open: "- Which sources?" }, briefUpdatedAt: NOW - 3 * H },
];
const SITES = [
  ["chatgpt", "https://chatgpt.com/c/"],
  ["claude", "https://claude.ai/chat/"],
  ["gemini", "https://gemini.google.com/app/"],
  ["deepseek", "https://chat.deepseek.com/a/chat/s/"],
  ["perplexity", "https://www.perplexity.ai/search/"],
];
const TITLES = [
  ["Pricing a SaaS for agencies", "f1"],
  ["Acme kickoff notes", "f2"],
  ["Résumé des entretiens: 東京 と 大阪", "f1"],
  ["Contract wording, second pass", "f1"],
  ["Quellen für die Studie über Bäume", "f3"],
  ["Литература и источники", "f5"],
  ["Weekend trip ideas 🚀", null],
  ["Fix the CSV export", null],
  ["Ünïcödé only title ñ", "f4"],
  ["Tax questions for March", null],
  ["Reading list", null],
  ["Plan: Q1   roadmap \"quoted\"", "f1"],
  ["Bibliographie annotée", "f5"],
];
const chats = TITLES.map(([title, folderId], i) => {
  const [site, base] = SITES[i % SITES.length];
  const chatId = `oldreader-${String(i + 1).padStart(2, "0")}`;
  const updatedAt = NOW - (i + 1) * H;
  const token = `token${i + 1}x`;
  return {
    key: `${site}:${chatId}`, site, chatId, url: base + chatId, title,
    savedAt: updatedAt - H, updatedAt, messageCount: 2, folderId, pinned: i === 0, tags: i % 3 === 0 ? ["work"] : [],
    messages: [
      { role: "user", text: `Question ${token}`, markdown: `Question ${token}: ${title}` },
      { role: "assistant", text: "", markdown: i === 3 ? "The word quillfeather is the one to find.\n\n" + "Long answer line.\n".repeat(3000) : `Answer for ${token}, with **bold** and \`code\`.` },
    ],
  };
});
const tokenOf = new Map(chats.map((c, i) => [c.key, `token${i + 1}x`]));
const searchKey = chats[3].key;

// The browser handle can list a folder (sync.js reads notes/ that way); the shared fs stand-in has no
// entries(), so add it here, in this script only.
if (typeof FsDirHandle.prototype.entries !== "function") {
  FsDirHandle.prototype.entries = async function* entries() {
    for (const d of fs.readdirSync(this.path, { withFileTypes: true })) {
      yield [d.name, d.isDirectory() ? await this.getDirectoryHandle(d.name) : await this.getFileHandle(d.name)];
    }
  };
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tk-old-reader-"));
const dir = path.join(tmp, "Threadkeep");
fs.mkdirSync(dir);

async function sync(now) {
  const root = new FsDirHandle(dir);
  const plan = await S.planSync(root, { chats, folders, projects, now, appVersion: "3.0.0" });
  if (plan.blocked) throw new Error(`sync blocked: ${plan.blocked}`);
  const result = await S.applySync(root, plan);
  if (!result.ok) throw new Error(`sync failed: ${result.error}`);
}

let index;
try {
  await sync(NOW);
  const idx1 = JSON.parse(fs.readFileSync(path.join(dir, ".threadkeep", "index.json"), "utf8"));
  const clients = idx1.projects.find((p) => p.id === "f1");
  // the user's own files in notes/: Threadkeep lists them on the next sync, never writes them
  fs.writeFileSync(path.join(dir, clients.dir, "notes", "Meeting with Acme.md"), "# Meeting\n\nThey liked the 20 a seat price. Café at 10.\n");
  fs.writeFileSync(path.join(dir, clients.dir, "notes", "todo.txt"), "send the logo options\n");
  await sync(NOW + H);
  index = JSON.parse(fs.readFileSync(path.join(dir, ".threadkeep", "index.json"), "utf8"));
} catch (e) {
  console.error(`old-reader: could not build the 3.0 folder: ${e.stack || e.message}`);
  process.exit(1);
}

check(index.version === 1, `index.json version is ${index.version}, want 1`);
check(index.minor === 1, `index.json minor is ${index.minor}, want 1`);
check(Array.isArray(index.projects) && index.projects.length === 2, "index.json should list 2 projects");
check(index.chats.length === chats.length, `index.json lists ${index.chats.length} chats, want ${chats.length}`);
const inProjects = index.chats.filter((c) => c.project);
check(inProjects.length > 0 && inProjects.every((c) => /^[^/]+\/chats\/([^/]+\/)?[^/]+\.md$/.test(c.file)), "project chats should live in <Project>/chats/ or <Project>/chats/<Folder>/");
const nested = index.chats.filter((c) => c.subfolder);
check(nested.length === 3, `index.json lists ${nested.length} chats in folders inside projects, want 3`);
check(nested.every((c) => c.project && /^[^/]+\/chats\/[^/]+\/[^/]+\.md$/.test(c.file) && c.file.split("/")[2] === c.subfolder && fs.existsSync(path.join(dir, c.file))), "nested chats should live in <Project>/chats/<Folder>/");
check(index.projects.every((p) => Array.isArray(p.folders)) && index.projects.reduce((n, p) => n + p.folders.length, 0) === 2, "index.json projects should list 2 folders");
check(index.chats.some((c) => !c.project && /^[a-z0-9-]+\/[^/]+\.md$/.test(c.file)), "some chats should stay in their site dir");
for (const p of index.projects) check(fs.existsSync(path.join(dir, p.dir, "Brief.md")), `missing ${p.dir}/Brief.md`);
const clientsP = index.projects.find((p) => p.id === "f1");
check(clientsP?.notes?.length === 2, `Clients notes listed: ${clientsP?.notes?.length}, want 2`);
const nonAscii = index.chats.filter((c) => /[^\x00-\x7f]/.test(c.file)).length;
check(nonAscii > 0, "some chat file names should be non-ASCII");
notes.push(`folder: ${index.chats.length} chats (${inProjects.length} in ${index.projects.length} projects, ${nested.length} of them in folders inside projects, ${nonAscii} non-ASCII file names), ${clientsP?.notes?.length ?? 0} notes`);
for (const c of nested) notes.push(`  nested: ${c.file}`);
const nestedIds = new Set(nested.map((c) => c.id));
const ids = index.chats.map((c) => c.id);
const keyOfId = new Map(index.chats.map((c) => [c.id, c.key ?? c.id]));
const titleOf = new Map(chats.map((c) => [c.key, c.title]));

// ---------- a minimal MCP stdio client ----------
function startServer(cmd, args, label) {
  // cwd outside this package: inside it, npx takes the local package of the same name and version
  // (threadkeep-mcp 0.2.0) for the one asked and finds no installed bin ("command not found", 127)
  const child = spawn(cmd, args, { cwd: tmp, stdio: ["pipe", "pipe", "pipe"], env: { ...process.env, npm_config_yes: "true", npm_config_update_notifier: "false" } });
  let buf = "";
  let stderr = "";
  const waiting = new Map();
  let nextId = 1;
  let exited = null;
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buf += d;
    let n;
    while ((n = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, n).trim();
      buf = buf.slice(n + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { failures.push(`${label}: stdout line is not JSON: ${line.slice(0, 120)}`); continue; }
      if (msg.id !== undefined && waiting.has(msg.id)) { const w = waiting.get(msg.id); waiting.delete(msg.id); clearTimeout(w.t); w.resolve(msg); }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => { stderr = (stderr + d).slice(-4000); });
  child.on("error", (e) => { exited = `spawn error: ${e.message}`; for (const w of waiting.values()) w.reject(new Error(exited)); waiting.clear(); });
  child.on("exit", (code, sig) => { exited = `exited with ${code ?? sig}`; for (const w of waiting.values()) w.reject(new Error(`${label} ${exited}`)); waiting.clear(); });
  const request = (method, params = {}) => new Promise((resolve, reject) => {
    if (exited) return reject(new Error(`${label} ${exited}`));
    const id = nextId++;
    const t = setTimeout(() => { waiting.delete(id); reject(new Error(`${label}: ${method} timed out`)); }, REQ_TIMEOUT);
    waiting.set(id, { resolve, reject, t });
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  });
  const notify = (method, params = {}) => child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  const stop = () => new Promise((resolve) => {
    if (exited) return resolve();
    child.once("exit", () => resolve());
    child.stdin.end();
    setTimeout(() => { if (!exited) child.kill("SIGKILL"); }, 3000);
  });
  return { request, notify, stop, get stderr() { return stderr; }, get exited() { return exited; } };
}

async function callTool(srv, label, name, args) {
  const r = await srv.request("tools/call", { name, arguments: args });
  if (r.error) throw new Error(`${label}: ${name} JSON-RPC error ${r.error.code}: ${r.error.message}`);
  const content = r.result?.content || [];
  if (r.result?.isError) throw new Error(`${label}: ${name} ${JSON.stringify(args).slice(0, 80)} failed: ${content.map((c) => c.text).join(" ").slice(0, 300)}`);
  return content.map((c) => c.text ?? "");
}
const asJson = (label, name, text) => { try { return JSON.parse(text); } catch { throw new Error(`${label}: ${name} answer is not JSON: ${String(text).slice(0, 200)}`); } };

const nestedSeen = new Set();
async function readerChecks(srv, label, { projectsToo }) {
  const init = await srv.request("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old-reader-check", version: "1.0.0" } });
  if (init.error) throw new Error(`${label}: initialize failed: ${init.error.message}`);
  const version = init.result?.serverInfo?.version;
  srv.notify("notifications/initialized");
  const tl = await srv.request("tools/list", {});
  const names = (tl.result?.tools || []).map((t) => t.name);
  for (const n of ["list_chats", "get_chat", "search_chats", ...(projectsToo ? ["list_projects", "get_project", "get_note"] : [])]) check(names.includes(n), `${label}: tools/list has no ${n}`);

  // list_chats page by page
  const listed = [];
  let cursor;
  let pages = 0;
  for (;;) {
    const [t] = await callTool(srv, label, "list_chats", { limit: 5, ...(cursor ? { cursor } : {}) });
    const j = asJson(label, "list_chats", t);
    pages++;
    check(j.total === ids.length, `${label}: list_chats total ${j.total}, want ${ids.length}`);
    for (const c of j.chats || []) listed.push(c.id);
    if (!j.next_cursor || pages > 20) break;
    cursor = j.next_cursor;
  }
  const missing = ids.filter((id) => !listed.includes(id));
  check(!missing.length, `${label}: list_chats missed ${missing.length} chats: ${missing.join(", ")}`);
  check(listed.length === new Set(listed).size, `${label}: list_chats repeated a chat across pages`);
  check(pages >= 3, `${label}: list_chats used ${pages} pages, want 3 or more at limit 5`);

  // get_chat for every id, every part
  let read = 0;
  let parts = 0;
  for (const id of ids) {
    let offset = 0;
    let body = "";
    let meta;
    for (let guard = 0; guard < 50; guard++) {
      const [head, text = ""] = await callTool(srv, label, "get_chat", { id, ...(offset ? { offset } : {}) });
      meta = asJson(label, "get_chat", head);
      body += text;
      parts++;
      if (meta.next_offset === undefined) break;
      offset = meta.next_offset;
    }
    const key = keyOfId.get(id);
    const ok = check(body.length > 0 && body.length === meta.total_chars, `${label}: get_chat ${id} read ${body.length} of ${meta?.total_chars} characters`)
      & check(body.includes(tokenOf.get(key) ?? "\0"), `${label}: get_chat ${id} text lacks its message`)
      & check(meta.title === titleOf.get(key) || String(meta.title).replace(/\s+/g, " ") === titleOf.get(key).replace(/\s+/g, " "), `${label}: get_chat ${id} title ${JSON.stringify(meta.title)}`);
    if (ok) read++;
  }

  // search_chats for one known word
  const [st] = await callTool(srv, label, "search_chats", { query: "quillfeather" });
  const searchId = index.chats.find((c) => (c.key ?? c.id) === searchKey)?.id ?? searchKey;
  check(st.includes(JSON.stringify(searchId)), `${label}: search_chats "quillfeather" did not find ${searchId}`);

  let projectLine = "";
  if (projectsToo) {
    const [lp] = await callTool(srv, label, "list_projects", {});
    const lj = asJson(label, "list_projects", lp);
    const plist = Array.isArray(lj) ? lj : lj.projects || [];
    check(plist.length === 2, `${label}: list_projects gave ${plist.length}, want 2`);
    for (const p of index.projects) {
      const want = index.chats.filter((c) => c.project === p.id).map((c) => c.id).sort();
      const lpItem = plist.find((x) => x.id === p.id);
      check(lpItem && lpItem.name === p.name && lpItem.chats === want.length, `${label}: list_projects entry for ${p.id} is ${JSON.stringify(lpItem)}`);
      const wantNested = want.filter((id) => nestedIds.has(id));
      check(wantNested.length > 0, `${label}: project ${p.id} should have chats in a folder in this fixture`);
      for (const by of [p.id, p.name.toLowerCase()]) {
        const [gh, gb = ""] = await callTool(srv, label, "get_project", { id_or_name: by });
        const gj = asJson(label, "get_project", gh);
        check(gj.id === p.id, `${label}: get_project ${JSON.stringify(by)} gave ${gj.id}`);
        const got = (gj.chats || []).map((c) => c.id).sort();
        check(JSON.stringify(got) === JSON.stringify(want), `${label}: get_project ${JSON.stringify(by)} chat list differs: got ${got.length}, want ${want.length}`);
        const lost = wantNested.filter((id) => !got.includes(id));
        check(!lost.length, `${label}: get_project ${JSON.stringify(by)} does not list the chats in its folders: ${lost.join(", ")}`);
        nestedSeen.add(`${label}:${p.id}`);
        check(gb.includes(projects.find((x) => x.id === p.id).brief.goal), `${label}: get_project ${p.id} brief lacks the goal`);
        check((gj.notes || []).length === (p.notes || []).length, `${label}: get_project ${p.id} notes ${gj.notes?.length}, want ${p.notes?.length}`);
      }
      const [pl] = await callTool(srv, label, "list_chats", { project: p.id, limit: 50 });
      const plj = asJson(label, "list_chats", pl);
      check(JSON.stringify((plj.chats || []).map((c) => c.id).sort()) === JSON.stringify(want), `${label}: list_chats project ${p.id} differs`);
      for (const n of p.notes || []) {
        const [, nb = ""] = await callTool(srv, label, "get_note", { project: p.id, file: n.file });
        check(nb.length > 0, `${label}: get_note ${n.file} was empty`);
      }
    }
    projectLine = `, ${plist.length} projects with briefs, chats (folder chats included) and notes`;
  }
  check(!srv.exited, `${label}: server ${srv.exited} during the checks`);
  const nestedRead = [...nestedIds].filter((id) => listed.includes(id)).length;
  return `${label} (server ${version}): ${listed.length}/${ids.length} listed in ${pages} pages, ${read}/${ids.length} read in ${parts} parts (${nestedRead}/${nestedIds.size} nested listed), search ok${projectLine}`;
}

async function runOne(cmd, args, label, opts) {
  const srv = startServer(cmd, args, label);
  try {
    notes.push(await readerChecks(srv, label, opts));
  } catch (e) {
    failures.push(e.message);
    const tail = srv.stderr.trim().split("\n").slice(-8).join("\n");
    if (tail) console.error(`--- ${label} stderr (last lines) ---\n${tail}`);
  } finally {
    await srv.stop();
  }
}

// ---------- 2. the published versions ----------
if (process.env.OLD_READER_SKIP_NPM === "1") notes.push("published: skipped (OLD_READER_SKIP_NPM=1)");
else {
  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  // 0.1.x has no project tools; 0.2.0 and later have them
  for (const spec of OLD_SPECS) await runOne(npx, ["-y", spec, "--dir", dir], `published ${spec}`, { projectsToo: !/@0\.1(\.|$)/.test(spec) });
}

// ---------- 3. the local 0.2.0 ----------
await runOne(process.execPath, [path.join(PKG, "bin", "threadkeep-mcp.js"), "--dir", dir], "local", { projectsToo: true });

fs.rmSync(tmp, { recursive: true, force: true });
console.log("old-reader check");
for (const n of notes) console.log(`  ${n}`);
if (failures.length) {
  console.log(`FAIL: ${failures.length} problem(s)`);
  for (const f of failures) console.log(`  - ${f}`);
  process.exit(1);
}
console.log("PASS");
