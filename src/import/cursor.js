// Cursor (now Grok Build) reader. Reads only two documented sources:
//
//   1. The agent transcript files Cursor hands to hooks as transcript_path:
//      ~/.cursor/projects/<slug>/agent-transcripts/<id>/<id>.jsonl (or
//      <id>.jsonl directly in agent-transcripts). JSON Lines records
//        { role: "user" | "assistant", message: { content: [ { type: "text", text }
//                                                         | { type: "tool_use", name, input } ] } }
//        { type: "turn_ended", status }
//   2. Markdown files the user saved with Cursor's own "Export Chat"
//      (parseCursorExport / scanCursorExports).
//
// Kept: user text (the <user_query> part when Cursor wraps it) and assistant
// text items. Dropped: tool_use items and their inputs, the <timestamp> line
// (used only for the session time), any other wrapper Cursor adds.
// Cursor's internal chat database is never opened, nor mcp.json or
// cli-config.json. A transcript whose records match neither shape counts as
// unreadable, so the command stops with "format changed" when most do.

import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";

const TRANSCRIPTS = "agent-transcripts";

export class CursorFormatChanged extends Error {
  constructor(msg = "Cursor changed how it stores chats") {
    super(msg);
    this.name = "CursorFormatChanged";
  }
}

function isObj(v) {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

const MONTHS = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };

// "Saturday, Nov 29, 2026, 10:15 AM (UTC+2)" -> ISO string, or "".
export function parseCursorTime(s) {
  const m = /([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2})(?::(\d{2}))? ?([AP]M)?(?: ?\(?(?:UTC|GMT)([+-]\d{1,2})(?::?(\d{2}))?\)?)?/i.exec(String(s));
  if (!m) return "";
  const mon = MONTHS[m[1].toLowerCase()];
  if (mon === undefined) return "";
  let h = Number(m[4]);
  if (m[7]) {
    const pm = m[7].toUpperCase() === "PM";
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
  }
  const offH = m[8] ? Number(m[8]) : 0;
  const offM = m[9] ? Number(m[9]) * Math.sign(offH || 1) : 0;
  const ms = Date.UTC(Number(m[3]), mon, Number(m[2]), h, Number(m[5]), Number(m[6] || 0)) - (offH * 60 + offM) * 60000;
  return Number.isNaN(ms) ? "" : new Date(ms).toISOString();
}

// The typed part of a user record's text, plus its timestamp when present.
export function userText(raw) {
  const text = String(raw);
  const ts = /<timestamp>([\s\S]{0,200}?)<\/timestamp>/.exec(text);
  const time = ts ? parseCursorTime(ts[1]) : "";
  const q = /<user_query>([\s\S]*?)<\/user_query>/.exec(text);
  if (q) return { text: q[1].trim(), time };
  const rest = text.replace(/<timestamp>[\s\S]{0,200}?<\/timestamp>/, "").trim();
  if (/^<[A-Za-z_-]{1,40}>/.test(rest)) return { text: "", time }; // a block Cursor added
  return { text: rest, time };
}

// Best effort: the working folder a project slug stands for, found by
// checking which folders exist (stat only, nothing is opened or read). The
// slug is the folder path with "/" (and sometimes "." or " ") turned into "-",
// so it is ambiguous; when no existing folder matches, the cwd stays empty.
// On Windows the slug starts with the drive letter ("c-Users-kim-code" or
// "C--Users-kim-code" for C:\Users\kim\code); a slug without one stays empty.
// Paths are built with the separator given, so the walk is the same on every
// computer and tests can run either layout anywhere.
export async function cwdFromSlug(slug, { stat = fs.stat, sep = path.sep, budget = 400 } = {}) {
  if ((sep !== "/" && sep !== "\\") || typeof slug !== "string" || !/^[A-Za-z0-9._ -]{1,512}$/.test(slug)) return "";
  const P = sep === "/" ? path.posix : path.win32;
  let start = "/";
  let rest = slug;
  if (sep === "\\") {
    const drive = /^([A-Za-z])-+(?=[^-])/.exec(slug);
    if (!drive) return "";
    start = drive[1].toUpperCase() + ":\\";
    rest = slug.slice(drive[0].length);
  }
  const parts = rest.split("-").filter((part, i) => part !== "" || i > 0);
  let left = budget;
  const isDir = async (p) => {
    if (left-- <= 0) return false;
    try {
      return (await stat(p)).isDirectory();
    } catch {
      return false;
    }
  };
  async function walk(dir, i) {
    if (i >= parts.length) return dir;
    for (let j = parts.length; j > i; j--) {
      const seg = parts.slice(i, j);
      for (const joiner of j - i === 1 ? [""] : ["-", ".", " ", "_"]) {
        const name = seg.join(joiner);
        if (!name || name === "." || name === "..") continue;
        const next = P.join(dir, name);
        if (await isDir(next)) {
          const found = await walk(next, j);
          if (found) return found;
        }
        if (left <= 0) return "";
      }
    }
    return "";
  }
  return walk(start, 0);
}

async function listTranscripts(root) {
  const out = [];
  let slugs;
  try {
    slugs = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }
  slugs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const s of slugs) {
    if (!s.isDirectory()) continue;
    const dir = path.join(root, s.name, TRANSCRIPTS);
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isFile()) {
        out.push({ slug: s.name, file: p, id: e.name.replace(/\.[^.]+$/, "") });
      } else if (e.isDirectory()) {
        let inner;
        try {
          inner = await fs.readdir(p, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const f of inner) {
          if (f.isFile() && f.name.endsWith(".jsonl")) out.push({ slug: s.name, file: path.join(p, f.name), id: f.name.replace(/\.jsonl$/, "") });
        }
      }
    }
  }
  return out;
}

// Reads one transcript. Returns null when no record has a known shape.
async function readTranscript(source) {
  const s = { messages: [], lines: 0, bad: 0, known: 0, unknown: 0, first: "", last: "" };
  for await (const raw of source) {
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
    if ((r.role === "user" || r.role === "assistant") && isObj(r.message) && Array.isArray(r.message.content)) {
      s.known++;
      const parts = [];
      const tools = [];
      for (const item of r.message.content) {
        if (!isObj(item)) continue;
        if (item.type === "text" && typeof item.text === "string") {
          if (r.role === "user") {
            const u = userText(item.text);
            if (u.time) {
              if (!s.first) s.first = u.time;
              s.last = u.time;
            }
            if (u.text) parts.push(u.text);
          } else {
            parts.push(item.text);
          }
        } else if (item.type === "tool_use" && typeof item.name === "string") {
          tools.push(item.name);
        }
      }
      const text = parts.join("\n\n").trim();
      if (text || tools.length) s.messages.push({ role: r.role, text, ...(tools.length ? { tools } : {}) });
    } else if (typeof r.type === "string" && r.role === undefined) {
      s.known++; // turn_ended and other markers: no text
    } else {
      s.unknown++;
    }
  }
  if (s.lines > 0 && s.known === 0) return null;
  return s;
}

export async function scanCursor({ root, since, open, lines }) {
  const files = await listTranscripts(root);
  const sinceMs = since instanceof Date && !Number.isNaN(since.getTime()) ? since.getTime() : 0;
  const out = { sessions: [], total: 0, unreadable: 0, version: "", lines: 0, unreadableLines: 0, unknownRecords: 0, refused: 0, notes: [], skipped: { tooBig: 0 } };
  const cwdCache = new Map();
  for (const f of files) {
    out.total++;
    if (!f.file.endsWith(".jsonl")) {
      out.unreadable++; // a transcript layout this version does not know
      continue;
    }
    let s;
    let st;
    try {
      const fh = await open(f.file);
      try {
        st = await fh.stat();
      } finally {
        await fh.close();
      }
      s = await readTranscript(lines(f.file));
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
    out.unknownRecords += s.unknown;
    if (s.lines > 0 && s.bad === s.lines) {
      out.unreadable++;
      continue;
    }
    const mtime = st ? new Date(st.mtimeMs).toISOString() : "";
    const birth = st && st.birthtimeMs > 0 ? new Date(st.birthtimeMs).toISOString() : mtime;
    const created = s.first || birth;
    const updated = [s.last, mtime].filter(Boolean).sort().pop() || created;
    if (sinceMs && new Date(updated).getTime() < sinceMs) continue;
    if (!cwdCache.has(f.slug)) cwdCache.set(f.slug, await cwdFromSlug(f.slug));
    out.sessions.push({
      id: f.id,
      title: "",
      cwd: cwdCache.get(f.slug),
      created,
      updated,
      toolVersion: "",
      messages: s.messages,
    });
  }
  return out;
}

// Cursor's "Export Chat" Markdown:
//   # <title>
//   _Exported on <date> at <time> from Cursor (<version>)_
//   ---
//   **User**
//   <text>
//   ---
//   **Cursor**
//   <text>
// Throws CursorFormatChanged when the file has no User or Cursor turn marker.
export function parseCursorExport(md) {
  const text = String(md).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  let title = "";
  let version = "";
  let exported = "";
  const messages = [];
  let role = null;
  let buf = [];
  let inFence = false;
  const flush = () => {
    if (role) {
      while (buf.length && buf[buf.length - 1].trim() === "") buf.pop();
      if (buf.length && /^-{3,}\s*$/.test(buf[buf.length - 1])) buf.pop();
      const t = buf.join("\n").trim();
      if (t) messages.push({ role, text: t });
    }
    buf = [];
  };
  for (const line of lines) {
    if (/^\s*(```|~~~)/.test(line)) inFence = !inFence;
    if (!inFence && /^\*\*(User|Cursor)\*\*\s*$/.test(line)) {
      flush();
      role = line.startsWith("**User") ? "user" : "assistant";
      continue;
    }
    if (role === null) {
      const h = /^#\s+(.+?)\s*$/.exec(line);
      if (h && !title) title = h[1];
      const e = /^_Exported on (.+?) from Cursor(?: \(([^)]{1,40})\))?_\s*$/.exec(line);
      if (e) {
        exported = e[1];
        version = e[2] || "";
      }
      continue;
    }
    buf.push(line);
  }
  flush();
  if (messages.length === 0 || !messages.some((m) => m.role === "user")) throw new CursorFormatChanged();
  const time = parseCursorTime(exported.replace(/ at /, ", ").replace(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/, (_, mo, d, y) => `${Object.keys(MONTHS)[Number(mo) - 1] || "x"} ${d}, ${y}`));
  return { title, version, time, messages };
}

// Reads export files the user names (any folder; each opened read-only
// through the given opener).
export async function scanCursorExports({ files, open }) {
  const out = { sessions: [], total: 0, unreadable: 0, version: "" };
  for (const file of files) {
    out.total++;
    let md;
    let st;
    try {
      const fh = await open(file);
      try {
        st = await fh.stat();
        md = await fh.readFile({ encoding: "utf8" });
      } finally {
        await fh.close();
      }
    } catch {
      out.unreadable++;
      continue;
    }
    let p;
    try {
      p = parseCursorExport(md);
    } catch {
      out.unreadable++;
      continue;
    }
    const when = p.time || new Date(st.mtimeMs).toISOString();
    const id = "export-" + createHash("sha256").update(`${p.title}\n${p.time}\n${p.messages[0].text}`, "utf8").digest("hex").slice(0, 16);
    if (p.version && !out.version) out.version = p.version;
    out.sessions.push({ id, title: p.title, cwd: "", created: when, updated: when, toolVersion: p.version, messages: p.messages });
  }
  return out;
}

export const CURSOR_READER = {
  id: "cursor",
  label: "Cursor",
  hint: "~/.cursor/projects",
  locate: (home) => path.join(home, ".cursor", "projects"),
  built: true,
  scan: scanCursor,
  scanExports: scanCursorExports,
};
