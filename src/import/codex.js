// Codex reader: ~/.codex/sessions/YYYY/MM/DD/rollout-*.jsonl (and
// ~/.codex/archived_sessions/). Two layouts are read:
//
//   current (0.1xx): { timestamp, type, payload } with type session_meta,
//     turn_context, response_item, event_msg
//   old (0.4x): no wrapper; a first line { id, timestamp, instructions, git },
//     { record_type } markers, then message / reasoning / function_call records
//
// Paginated history (0.17x): the same wrapper plus an "ordinal" on each line,
// and session_meta may carry history_mode "paginated", a history_base
// { thread_id, end_ordinal_exclusive, end_byte_offset } and
// subagent_history_start_ordinal. A fork or a revert writes a new rollout
// that holds only its own turns and points at the earlier rollout for the
// rest. A reverted thread's file name is rollout-<time>-<thread id>_<rollout
// id>.jsonl and the old rollout stays on disk. The reader joins the earlier
// part back on (up to end_byte_offset) and keeps only the newest rollout of a
// reverted thread. A history_mode it does not know makes the file unreadable,
// so the command stops with "format changed" instead of guessing.
//
// Kept: messages with role "user" (input_text items) and "assistant"
// (output_text items). Dropped: event_msg copies of the same text, the
// developer and system roles, reasoning, function calls and their output, web
// search calls, token counts, and user turns Codex injects itself
// (<environment_context>, <user_instructions>, AGENTS.md instructions, ...).
//
// Sessions that Codex copied in from other tools are listed by id in
// external_agent_session_imports.json; those are skipped so one conversation
// is never imported twice. Only the ids are read from that file.
//
// Never opened: auth.json, config.toml, the SQLite files, logs, memories,
// shell snapshots. Every file goes through the shared opener.

import fs from "node:fs/promises";
import path from "node:path";
import readline from "node:readline";
import zlib from "node:zlib";

const IMPORTS_FILE = "external_agent_session_imports.json";
const INDEX_FILE = "session_index.jsonl";
const SESSION_DIRS = ["sessions", "archived_sessions"];
const ROLLOUT = /^rollout-.*\.jsonl(\.zst)?$/;
const HISTORY_MODES = new Set(["legacy", "paginated"]);
const MAX_BASE_DEPTH = 32;

// The rollout id in a file name: the part after "_" for a reverted thread,
// else the thread id itself.
export function rolloutIdOf(name) {
  const m = /^rollout-\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}-([^.]+)\.jsonl(?:\.zst)?$/.exec(name);
  if (!m) return "";
  const ids = m[1];
  const i = ids.indexOf("_");
  return i === -1 ? ids : ids.slice(i + 1);
}

// User turns that Codex (or a tool it copied from) writes itself.
const INJECTED = [
  /^<environment_context>/,
  /^<user_instructions>/,
  /^<heartbeat>/,
  /^<INSTRUCTIONS>/i,
  /^# AGENTS\.md instructions/,
  /^<turn_aborted>/,
  /^<task-notification>/,
  /^<command-name>/,
  /^<command-message>/,
  /^<local-command-stdout>/,
  /^<local-command-caveat>/,
  /^<bash-input>/,
  /^<bash-stdout>/,
  /^<bash-stderr>/,
  /^<system-reminder>/,
];

export function isInjected(text) {
  const t = String(text).trimStart();
  return INJECTED.some((re) => re.test(t));
}

// The Codex IDE extension puts the editor's state (active file, open tabs,
// selections) in front of what the person typed, under "# Context from my
// IDE setup:", then "## My request for Codex:". Keep only the request; with
// no request heading the whole item is editor state and is left out.
const IDE_HEAD = /^\s*# Context from my IDE setup:/;
const IDE_REQUEST = "## My request for Codex:";
export function ideRequest(text) {
  const t = String(text);
  if (!IDE_HEAD.test(t)) return t;
  const i = t.indexOf(IDE_REQUEST);
  return i === -1 ? "" : t.slice(i + IDE_REQUEST.length).trim();
}

// Compares "0.133.0" style versions.
function newer(a, b) {
  const x = String(a).split(".").map((n) => parseInt(n, 10) || 0);
  const y = String(b).split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  }
  return false;
}

function isObj(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

function validTime(t) {
  if (typeof t !== "string" || !t) return "";
  const ms = new Date(t).getTime();
  return Number.isNaN(ms) ? "" : new Date(ms).toISOString();
}

// Lists rollout files under root/sessions and root/archived_sessions. Symlinked
// folders are not followed.
async function listRollouts(root) {
  const out = [];
  async function walk(dir, archived) {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) await walk(p, archived);
      else if (e.isFile() && ROLLOUT.test(e.name)) out.push({ file: p, archived, zst: e.name.endsWith(".zst"), rolloutId: rolloutIdOf(e.name) });
    }
  }
  for (const d of SESSION_DIRS) await walk(path.join(root, d), d === "archived_sessions");
  return out;
}

// Ids of sessions Codex copied in from other tools. Reads the ids only.
async function importedIds(root, open) {
  const ids = new Set();
  let fh;
  try {
    fh = await open(IMPORTS_FILE);
  } catch {
    return { ids, ok: false };
  }
  try {
    const data = JSON.parse(await fh.readFile({ encoding: "utf8" }));
    const records = isObj(data) && Array.isArray(data.records) ? data.records : [];
    for (const r of records) {
      if (isObj(r) && typeof r.imported_thread_id === "string" && r.imported_thread_id) ids.add(r.imported_thread_id);
    }
    return { ids, ok: true };
  } catch {
    return { ids, ok: false };
  } finally {
    await fh.close();
  }
}

// Thread names from session_index.jsonl: { id, thread_name } only.
async function threadNames(lines) {
  const names = new Map();
  try {
    for await (const line of lines(INDEX_FILE)) {
      let r;
      try {
        r = JSON.parse(line);
      } catch {
        continue;
      }
      if (isObj(r) && typeof r.id === "string" && typeof r.thread_name === "string" && r.thread_name.trim()) {
        names.set(r.id, r.thread_name);
      }
    }
  } catch {
    // No index file: titles fall back to the first user turn.
  }
  return names;
}

async function* zstLines(open, file) {
  const fh = await open(file);
  const stream = fh.createReadStream().pipe(zlib.createZstdDecompress());
  stream.setEncoding("utf8");
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) yield line;
  } finally {
    rl.close();
    stream.destroy();
    await fh.close().catch(() => {});
  }
}

// One message record (payload of a response_item, or an old-layout record).
function messageTurn(rec, s, pos = {}) {
  if (rec.type !== "message" || !Array.isArray(rec.content)) return;
  const role = rec.role;
  if (role !== "user" && role !== "assistant") return; // developer, system
  const want = role === "user" ? "input_text" : "output_text";
  const parts = [];
  for (const item of rec.content) {
    if (!isObj(item)) continue;
    if (item.type === want && typeof item.text === "string") {
      if (role === "user" && isInjected(item.text)) {
        const cwd = /<cwd>([^<\n]{1,4096})<\/cwd>/.exec(item.text);
        if (cwd && !s.cwd) s.cwd = cwd[1].trim();
        continue;
      }
      const kept = role === "user" ? ideRequest(item.text) : item.text;
      if (kept) parts.push(kept);
    } else if (role === "user" && item.type === "input_image") {
      parts.push("[Picture]");
    }
  }
  const text = parts.join("\n\n").trim();
  if (text) s.messages.push({ role, text, at: pos.at ?? 0, ord: pos.ord });
}

// Reads one rollout. Returns the session, or null when the file has no
// session header (an unknown layout).
async function readRollout(source, s0) {
  const s = { id: "", title: "", cwd: "", created: "", updated: "", toolVersion: "", messages: [], lines: 0, bad: 0, base: null, subStart: null, mode: "" };
  let header = false;
  let unknownMode = false;
  let at = 0; // byte offset of the current line in the decoded JSONL
  const touch = (t) => {
    const v = validTime(t);
    if (!v) return;
    if (!s.created || v < s.created) s.created = v;
    if (!s.updated || v > s.updated) s.updated = v;
  };
  for await (const raw of source) {
    const lineAt = at;
    at += Buffer.byteLength(raw, "utf8") + 1;
    if (raw.trim() === "") continue;
    s.lines++;
    let r;
    try {
      r = JSON.parse(raw);
    } catch {
      s.bad++;
      continue;
    }
    if (!isObj(r)) {
      s.bad++;
      continue;
    }
    if (typeof r.type === "string" && isObj(r.payload)) {
      // Current layout.
      touch(r.timestamp);
      const p = r.payload;
      if (r.type === "session_meta") {
        if (typeof p.id === "string" && p.id && !s.id) {
          s.id = p.id;
          header = true;
        }
        if (typeof p.cwd === "string" && p.cwd && !s.cwd) s.cwd = p.cwd;
        if (typeof p.cli_version === "string") s.toolVersion = p.cli_version;
        if (s.id === p.id) {
          if (p.history_mode !== undefined) {
            if (typeof p.history_mode === "string" && HISTORY_MODES.has(p.history_mode)) s.mode = p.history_mode;
            else unknownMode = true;
          }
          const b = p.history_base;
          if (isObj(b) && typeof b.thread_id === "string" && b.thread_id) {
            const end = Number(b.end_byte_offset);
            s.base = { rolloutId: b.thread_id, end: Number.isFinite(end) && end > 0 ? end : 0 };
          }
          const st = Number(p.subagent_history_start_ordinal);
          if (p.subagent_history_start_ordinal != null && Number.isFinite(st)) s.subStart = st;
        }
        touch(p.timestamp);
      } else if (r.type === "turn_context") {
        if (typeof p.cwd === "string" && p.cwd && !s.cwd) s.cwd = p.cwd;
      } else if (r.type === "response_item") {
        const ord = typeof r.ordinal === "number" && Number.isFinite(r.ordinal) ? r.ordinal : undefined;
        messageTurn(p, s, { at: lineAt, ord });
      }
      // event_msg and anything else: ignored (event_msg repeats the text).
    } else if (!header && typeof r.id === "string" && r.id && r.type === undefined && "timestamp" in r) {
      // Old layout header line.
      s.id = r.id;
      header = true;
      touch(r.timestamp);
    } else if (r.type === "message") {
      messageTurn(r, s, { at: lineAt });
    }
    // record_type markers, reasoning, function_call(_output): ignored.
  }
  if (unknownMode) return null;
  return header ? s : null;
}

// A spawned helper thread's records before its start ordinal are context it
// inherited from its parent, not its own turns.
function ownMessages(s) {
  if (s.subStart == null) return s.messages;
  return s.messages.filter((m) => m.ord === undefined || m.ord >= s.subStart);
}

// The turns a rollout inherits through history_base, oldest first: the base
// rollout's messages that start before end_byte_offset, after its own base.
// Returns null when a base file is missing.
function inherited(s, byRollout, depth = 0) {
  if (!s.base || s.subStart != null) return [];
  const b = byRollout.get(s.base.rolloutId);
  if (!b || depth >= MAX_BASE_DEPTH || b.s === s) return null;
  const before = inherited(b.s, byRollout, depth + 1);
  const own = s.base.end ? b.s.messages.filter((m) => m.at < s.base.end) : b.s.messages;
  return before === null ? null : [...before, ...ownMessages({ ...b.s, messages: own })];
}

export async function scanCodex({ root, since, open, lines }) {
  const { ids: imported } = await importedIds(root, open);
  const names = await threadNames(lines);
  const files = await listRollouts(root);
  const canZst = typeof zlib.createZstdDecompress === "function";
  const sinceMs = since instanceof Date && !Number.isNaN(since.getTime()) ? since.getTime() : 0;

  const out = {
    sessions: [],
    total: 0,
    unreadable: 0,
    version: "",
    lines: 0,
    unreadableLines: 0,
    skippedImported: 0,
    skippedCompressed: 0,
    archived: 0,
    refused: 0,
    notes: [],
    skipped: { tooBig: 0 },
  };
  const read = [];
  for (const f of files) {
    if (f.zst && !canZst) {
      out.skippedCompressed++;
      continue;
    }
    out.total++;
    let s;
    try {
      s = await readRollout(f.zst ? zstLines(open, f.file) : lines(f.file));
    } catch (e) {
      if (e && e.name === "SourceRefused") {
        if (e.reason === "too-big") out.skipped.tooBig++;
        else out.refused++;
        out.total--;
        continue;
      }
      out.unreadable++;
      continue;
    }
    if (!s) {
      out.unreadable++;
      continue;
    }
    out.lines += s.lines;
    out.unreadableLines += s.bad;
    if (s.lines > 0 && s.bad === s.lines) {
      out.unreadable++;
      continue;
    }
    if (s.toolVersion && (!out.version || newer(s.toolVersion, out.version))) out.version = s.toolVersion;
    read.push({ f, s });
  }

  // Rollouts by rollout id (the first copy wins when the same file sits in
  // both sessions and archived_sessions), and the ids other rollouts of the
  // same thread build on (a reverted thread's older rollouts).
  const byRollout = new Map();
  const replaced = new Set();
  for (const r of read) {
    const rid = r.f.rolloutId || r.s.id;
    if (!byRollout.has(rid)) byRollout.set(rid, r);
  }
  for (const r of read) {
    if (r.s.base && byRollout.get(r.s.base.rolloutId)?.s.id === r.s.id) replaced.add(r.s.base.rolloutId);
  }
  // One rollout per thread: one no other rollout replaced, newest first.
  const pick = new Map();
  for (const r of read) {
    const rid = r.f.rolloutId || r.s.id;
    if (byRollout.get(rid) !== r) continue;
    const cur = pick.get(r.s.id);
    const live = !replaced.has(rid);
    if (!cur) pick.set(r.s.id, { r, live });
    else if (live && (!cur.live || (r.s.updated || "") > (cur.r.s.updated || ""))) pick.set(r.s.id, { r, live });
  }
  let missingBase = 0;
  const seen = new Set();
  for (const r of read) {
    const { f, s } = r;
    if (imported.has(s.id)) {
      out.skippedImported++;
      continue;
    }
    if (seen.has(s.id)) continue; // same thread in both folders, or an older rollout of a reverted thread
    if (pick.get(s.id)?.r !== r) continue;
    seen.add(s.id);
    if (f.archived) out.archived++;
    if (sinceMs && s.updated && new Date(s.updated).getTime() < sinceMs) continue;
    let before = inherited(s, byRollout);
    if (before === null) {
      missingBase++;
      before = [];
    }
    out.sessions.push({
      id: s.id,
      title: names.get(s.id) || "",
      cwd: s.cwd,
      created: s.created,
      updated: s.updated || s.created,
      toolVersion: s.toolVersion,
      messages: [...before, ...ownMessages(s)].map((m) => ({ role: m.role, text: m.text })),
    });
  }
  out.skipped.missingBase = missingBase;
  if (missingBase) {
    out.notes.push(
      `${missingBase} Codex ${missingBase === 1 ? "session continues" : "sessions continue"} an earlier session whose file is gone, so only ${missingBase === 1 ? "its" : "their"} own turns were read.`,
    );
  }
  if (out.skippedCompressed) {
    out.notes.push(
      `${out.skippedCompressed} compressed Codex ${out.skippedCompressed === 1 ? "session" : "sessions"} (.zst) skipped: this Node cannot unpack them (Node 22.15 or newer can).`,
    );
  }
  out.skipped.refused = out.refused;
  out.skipped.imported = out.skippedImported;
  out.skipped.compressed = out.skippedCompressed;
  if (out.skippedImported) {
    out.notes.push(
      `${out.skippedImported} Codex ${out.skippedImported === 1 ? "session was" : "sessions were"} copied in from other tools and skipped, so nothing is imported twice.`,
    );
  }
  return out;
}

export const CODEX_READER = {
  id: "codex",
  label: "Codex",
  hint: "~/.codex/sessions",
  // The reader's folder is ~/.codex, but it opens only the rollouts under
  // sessions/ and archived_sessions/, the session index and the import list.
  locate: (home) => path.join(home, ".codex"),
  built: true,
  scan: scanCodex,
};
