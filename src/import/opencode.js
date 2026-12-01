// opencode reader: ~/.local/share/opencode/opencode.db, a SQLite database,
// opened read-only with node:sqlite (Node 22.13 or newer).
//
// Reads only the project, session, message and part tables, and only the
// columns named below. Never the account, permission or share tables, and
// never auth.json.
// Keeps: user and assistant messages' "text" parts.
// Drops: sub-sessions (parent_id set), synthetic and ignored text parts,
// compaction summaries, and every other part type (reasoning, tool, patch,
// file, step-start, step-finish, compaction). Tool names are kept for
// --tool-notes.
// A database without these tables and columns is a layout this reader does
// not know: it reports every session unreadable, so the command stops with
// "format changed" (exit 4).
//
// Checked against 1.1.51 and 1.19.6. 1.19.6 adds columns (session.path,
// workspace_id, metadata, cost and token totals, revert, model, ...) and new
// tables, among them session_message, a newer per-session message table that
// opencode's own command line does not write yet (its turns still go to
// message and part). From that table only session_id is read, to count rows:
// a session whose turns sit only there is reported unreadable instead of
// being skipped as empty.

import path from "node:path";

export const DB_FILE = "opencode.db";

// The tables and columns this reader reads: nothing else is queried.
export const LAYOUT = {
  project: ["id", "worktree"],
  session: ["id", "project_id", "parent_id", "directory", "title", "version", "time_created", "time_updated"],
  message: ["id", "session_id", "time_created", "data"],
  part: ["id", "message_id", "session_id", "data"],
};

// Newer tables read only to count rows per session (never their data).
export const NEWER = {
  session_message: ["session_id"],
};

async function defaultOpenDb(file) {
  const { DatabaseSync } = await import("node:sqlite");
  return new DatabaseSync(file, { readOnly: true });
}

function quoteId(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

// Missing tables or columns, as "table" or "table.column" names.
export function missingLayout(db) {
  const missing = [];
  for (const [table, cols] of Object.entries(LAYOUT)) {
    const have = new Set(db.prepare(`PRAGMA table_info(${quoteId(table)})`).all().map((c) => c.name));
    if (have.size === 0) {
      missing.push(table);
      continue;
    }
    for (const c of cols) if (!have.has(c)) missing.push(`${table}.${c}`);
  }
  return missing;
}

// Rows per session in the newer message table, when it exists. Only the
// session_id column is read.
function newerCounts(db) {
  const counts = new Map();
  for (const [table, cols] of Object.entries(NEWER)) {
    let have;
    try {
      have = new Set(db.prepare(`PRAGMA table_info(${quoteId(table)})`).all().map((c) => c.name));
    } catch {
      continue;
    }
    if (!cols.every((c) => have.has(c))) continue;
    try {
      for (const r of db.prepare(`SELECT session_id, count(*) AS n FROM ${quoteId(table)} GROUP BY session_id`).all()) {
        counts.set(String(r.session_id), (counts.get(String(r.session_id)) || 0) + (Number(r.n) || 0));
      }
    } catch {
      // Unreadable newer table: counts stay empty, the main tables still read.
    }
  }
  return counts;
}

// opencode stores milliseconds; a value that looks like seconds is scaled.
function toMs(v) {
  const n = Number(v);
  if (!Number.isFinite(n) || n <= 0) return NaN;
  return n < 1e12 ? n * 1000 : n;
}

function iso(v) {
  const t = toMs(v);
  return Number.isNaN(t) ? "" : new Date(t).toISOString();
}

function parseJson(s) {
  try {
    const v = JSON.parse(String(s));
    return v && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

function newerVersion(a, b) {
  if (!a) return b || "";
  if (!b) return a;
  const pa = String(a).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  const pb = String(b).split(/[.-]/).map((x) => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) > (pb[i] || 0) ? a : b;
  }
  return a;
}

export const opencode = {
  id: "opencode",
  label: "opencode",
  hint: "~/.local/share/opencode",
  locate: (home) => path.join(home, ".local", "share", "opencode"),
  minNode: "22.13.0",
  built: true,
  // ctx: { root, since, check } from the command; openDb is for tests.
  async scan({ root, since, check, openDb = defaultOpenDb }) {
    const cutoff = since instanceof Date ? since.getTime() : -Infinity;
    // A database is not read into memory, so it gets a larger cap than a transcript.
    const real = await check(DB_FILE, { maxBytes: 4 * 1024 * 1024 * 1024 });
    const db = await openDb(real);
    try {
      const missing = missingLayout(db);
      if (missing.length) {
        let n = 0;
        try {
          n = Number(db.prepare(`SELECT count(*) AS n FROM ${quoteId("session")}`).get()?.n) || 0;
        } catch {
          n = 0;
        }
        const total = Math.max(1, n);
        return { sessions: [], total, unreadable: total, version: "", records: total, unreadableLines: total, missing };
      }

      const worktrees = new Map();
      for (const p of db.prepare("SELECT id, worktree FROM project").all()) worktrees.set(p.id, p.worktree);

      const newer = newerCounts(db);
      let newerOnly = 0;
      const msgStmt = db.prepare("SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id");
      const partStmt = db.prepare("SELECT message_id, data FROM part WHERE session_id = ? ORDER BY id");

      const sessions = [];
      let total = 0;
      let unreadable = 0;
      let records = 0;
      let unreadableLines = 0;
      let subSessions = 0;
      let older = 0;
      let version = "";
      const rows = db
        .prepare("SELECT id, project_id, parent_id, directory, title, version, time_created, time_updated FROM session ORDER BY time_created, id")
        .all();
      for (const row of rows) {
        if (row.parent_id) {
          subSessions++;
          continue;
        }
        const updated = toMs(row.time_updated);
        if (!Number.isNaN(updated) && updated < cutoff) {
          older++;
          continue;
        }
        total++;
        const parts = new Map();
        let broken = 0;
        let count = 0;
        for (const p of partStmt.all(row.id)) {
          count++;
          const d = parseJson(p.data);
          if (!d) {
            broken++;
            continue;
          }
          if (!parts.has(p.message_id)) parts.set(p.message_id, []);
          parts.get(p.message_id).push(d);
        }
        const messages = [];
        for (const m of msgStmt.all(row.id)) {
          count++;
          const d = parseJson(m.data);
          if (!d) {
            broken++;
            continue;
          }
          if (d.role !== "user" && d.role !== "assistant") continue;
          // An assistant message marked summary is a compaction summary, not a reply.
          if (d.role === "assistant" && d.summary === true) continue;
          const texts = [];
          const tools = [];
          for (const p of parts.get(m.id) || []) {
            if (p.type === "text") {
              if (p.synthetic || p.ignored) continue;
              if (typeof p.text === "string" && p.text.trim()) texts.push(p.text.trim());
            } else if (p.type === "tool" && d.role === "assistant" && typeof p.tool === "string" && p.tool) {
              tools.push(p.tool);
            }
          }
          if (!texts.length && !tools.length) continue;
          const out = { role: d.role, text: texts.join("\n\n") };
          if (tools.length) out.tools = tools;
          messages.push(out);
        }
        records += count;
        unreadableLines += broken;
        if (count > 0 && broken === count) {
          unreadable++;
          continue;
        }
        if (count === 0 && (newer.get(String(row.id)) || 0) > 0) {
          // The turns exist, but only in a table this reader does not read.
          unreadable++;
          newerOnly++;
          continue;
        }
        const v = typeof row.version === "string" ? row.version : "";
        version = newerVersion(version, v);
        sessions.push({
          id: String(row.id),
          title: typeof row.title === "string" ? row.title.replace(/\s+/g, " ").trim() : "",
          cwd: (typeof row.directory === "string" && row.directory) || worktrees.get(row.project_id) || "",
          created: iso(row.time_created),
          updated: iso(row.time_updated) || iso(row.time_created),
          toolVersion: v,
          messages,
        });
      }
      return { sessions, total, unreadable, version, records, unreadableLines, skipped: { subSessions, older, newerOnly } };
    } finally {
      db.close();
    }
  },
};
