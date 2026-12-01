// The import file, contract "threadkeep-import 1" (IMPORT-SPEC-3.1 section 2.3).
//
// One file per coding session, written by the import command into
// <Threadkeep folder>/.threadkeep/inbox/<site>-<tag>.md and read by the
// Threadkeep library page. Front matter values are JSON after the first ": "
// (as in every Threadkeep memory file). Messages are split ONLY on boundary
// lines of the exact form "<!-- tk-xxxxxxxx user -->" or
// "<!-- tk-xxxxxxxx assistant -->", where tk-xxxxxxxx is chosen so that it
// occurs nowhere in the kept text. Headings are never parsed, so a "## You"
// inside a message cannot split it.

import { createHash, randomBytes } from "node:crypto";
import { parseFrontMatter } from "../frontmatter.js";

export const IMPORT_FORMAT = 1;
export const INBOX_DIR = [".threadkeep", "inbox"];
export const ROLES = ["user", "assistant"];

// Front matter keys in the order they are written.
export const KEYS = [
  "threadkeep_import",
  "id",
  "site",
  "site_name",
  "title",
  "project",
  "folder",
  "repo",
  "repo_id",
  "created",
  "updated",
  "messages",
  "redacted",
  "tool_version",
  "boundary",
];

const BOUNDARY = /^tk-[0-9a-f]{8}$/;
const SITE = /^[a-z0-9-]{1,32}$/;

export class ImportFileError extends Error {
  // kind: "not-import" (not a Threadkeep import file), "newer" (made by a newer
  // threadkeep-mcp), "broken" (an import file that does not parse)
  constructor(kind, message) {
    super(message);
    this.name = "ImportFileError";
    this.kind = kind;
  }
}

// "claude-code:abc" -> "claude-code-<first 12 hex of sha256("claude-code:abc")>.md"
export function importFileName(id, site) {
  const s = typeof site === "string" && site ? site : String(id).split(":")[0];
  if (!SITE.test(s)) throw new ImportFileError("broken", `bad site id: ${JSON.stringify(s)}`);
  return `${s}-${idTag(id)}.md`;
}

export function idTag(id) {
  return createHash("sha256").update(String(id), "utf8").digest("hex").slice(0, 12);
}

// LF only, no leading or trailing blank lines.
export function cleanText(text) {
  return String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .replace(/^\n+/, "")
    .replace(/\s+$/, "");
}

// "2026-11-30T08:08:00.123Z" or a Date or a number -> "2026-11-30T08:08:00Z" ("" when unknown).
export function isoSeconds(value) {
  if (value === undefined || value === null || value === "") return "";
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toISOString().replace(/\.\d{3}Z$/, "Z");
}

// Joins consecutive messages of the same role with one blank line, drops
// empty ones. With toolNotes, a joined assistant turn ends with
// "*Used tools: Edit, Bash (4 calls)*" (tool names only, never inputs or outputs).
export function joinMessages(messages, { toolNotes = false } = {}) {
  const out = [];
  for (const m of messages || []) {
    if (!m || !ROLES.includes(m.role)) continue;
    const text = cleanText(m.text);
    const tools = Array.isArray(m.tools) ? m.tools.filter((t) => typeof t === "string" && t) : [];
    const last = out[out.length - 1];
    if (last && last.role === m.role) {
      if (text) last.text = last.text ? `${last.text}\n\n${text}` : text;
      last.tools.push(...tools);
    } else {
      out.push({ role: m.role, text, tools: [...tools] });
    }
  }
  const kept = [];
  for (const m of out) {
    let text = m.text;
    if (toolNotes && m.role === "assistant" && m.tools.length) {
      const names = [...new Set(m.tools)];
      const n = m.tools.length;
      const note = `*Used tools: ${names.join(", ")} (${n} ${n === 1 ? "call" : "calls"})*`;
      text = text ? `${text}\n\n${note}` : note;
    }
    if (text) kept.push({ role: m.role, text });
  }
  return kept;
}

// 8 random hex chars such that "<!-- tk-xxxxxxxx" occurs nowhere in the texts.
export function pickBoundary(texts, random = () => randomBytes(4).toString("hex")) {
  const all = Array.isArray(texts) ? texts : [texts];
  for (let i = 0; i < 1000; i++) {
    const b = `tk-${String(random()).toLowerCase()}`;
    if (!BOUNDARY.test(b)) continue;
    const mark = `<!-- ${b}`;
    if (!all.some((t) => String(t).includes(mark))) return b;
  }
  throw new ImportFileError("broken", "could not pick a boundary");
}

function oneLine(value) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}

// session: { id, site, siteName, title, project, folder, repo, repoId,
//            created, updated, toolVersion, redacted, messages: [{ role, text, tools? }] }
// Returns { name, text, boundary, messages } where messages are the joined ones.
export function buildImportFile(session, { toolNotes = false, random } = {}) {
  const site = session.site;
  if (!SITE.test(String(site))) throw new ImportFileError("broken", `bad site id: ${JSON.stringify(site)}`);
  const id = String(session.id ?? "");
  if (!id.startsWith(`${site}:`) || id.length <= site.length + 1) {
    throw new ImportFileError("broken", `chat id must be "${site}:<session id>"`);
  }
  const messages = joinMessages(session.messages, { toolNotes });
  const title = oneLine(session.title);
  const boundary = pickBoundary([title, ...messages.map((m) => m.text)], random);
  const values = {
    threadkeep_import: IMPORT_FORMAT,
    id,
    site,
    site_name: oneLine(session.siteName || site),
    title,
    project: oneLine(session.project),
    folder: oneLine(session.folder),
    repo: oneLine(session.repo),
    repo_id: String(session.repoId ?? ""),
    created: isoSeconds(session.created),
    updated: isoSeconds(session.updated || session.created),
    messages: messages.length,
    redacted: Number.isInteger(session.redacted) && session.redacted > 0 ? session.redacted : 0,
    tool_version: oneLine(session.toolVersion),
    boundary,
  };
  const lines = ["---"];
  for (const k of KEYS) lines.push(`${k}: ${JSON.stringify(values[k])}`);
  lines.push("---");
  for (const m of messages) {
    lines.push(`<!-- ${boundary} ${m.role} -->`);
    lines.push(m.text);
  }
  return { name: importFileName(id, site), text: lines.join("\n") + "\n", boundary, messages };
}

// Parses an import file. Throws ImportFileError for anything that is not a
// complete "threadkeep-import 1" file.
export function parseImportFile(text) {
  if (typeof text !== "string") throw new ImportFileError("not-import", "Not a Threadkeep import file.");
  const src = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const { fields, body } = parseFrontMatter(src);
  const version = fields.threadkeep_import;
  if (version === undefined) throw new ImportFileError("not-import", "Not a Threadkeep import file.");
  if (!Number.isInteger(version) || version < 1) throw new ImportFileError("not-import", "Not a Threadkeep import file.");
  if (version > IMPORT_FORMAT) {
    throw new ImportFileError("newer", "Made by a newer threadkeep-mcp. Update Threadkeep to import it.");
  }
  const boundary = fields.boundary;
  if (typeof boundary !== "string" || !BOUNDARY.test(boundary)) throw new ImportFileError("broken", "missing or bad boundary");
  if (typeof fields.site !== "string" || !SITE.test(fields.site)) throw new ImportFileError("broken", "missing or bad site");
  if (typeof fields.id !== "string" || !fields.id.startsWith(`${fields.site}:`)) throw new ImportFileError("broken", "missing or bad id");

  const markUser = `<!-- ${boundary} user -->`;
  const markAssistant = `<!-- ${boundary} assistant -->`;
  const messages = [];
  let current = null;
  let buf = [];
  const flush = () => {
    if (current) messages.push({ role: current, text: buf.join("\n") });
  };
  const lines = body.split("\n");
  // The file ends with one newline: the split leaves one empty last item.
  if (lines.length && lines[lines.length - 1] === "") lines.pop();
  for (const line of lines) {
    const role = line === markUser ? "user" : line === markAssistant ? "assistant" : null;
    if (role) {
      flush();
      current = role;
      buf = [];
    } else if (current) {
      buf.push(line);
    } else if (line.trim() !== "") {
      throw new ImportFileError("broken", "text before the first message");
    }
  }
  flush();
  if (Number.isInteger(fields.messages) && fields.messages !== messages.length) {
    throw new ImportFileError("broken", `front matter says ${fields.messages} messages, found ${messages.length}`);
  }
  const meta = {};
  for (const k of KEYS) if (k in fields) meta[k] = fields[k];
  return { meta, messages };
}
