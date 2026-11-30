import fs from "node:fs/promises";
import path from "node:path";
import { resolveInside, readInside, isInside, PathRefused, checkRelativeShape } from "./paths.js";

export const INDEX_REL = ".threadkeep/index.json";
export const MAX_INDEX_BYTES = 64 * 1024 * 1024;
export const MAX_CHATS = 50000;

export class LibraryError extends Error {}

// Opens a memory folder. Throws LibraryError with a message fit for stderr
// when the folder is missing or has no valid index.json, so nobody points the
// server at a home folder by mistake (MEMORY-SPEC 1.3).
// Returns the folder's realpath, the parsed index and the accepted chats.
export async function openLibrary(dir, { warn = () => {} } = {}) {
  const abs = path.resolve(dir);
  let root;
  try {
    root = await fs.realpath(abs);
  } catch {
    throw new LibraryError(`folder not found: ${abs}`);
  }
  const st = await fs.stat(root);
  if (!st.isDirectory()) throw new LibraryError(`not a folder: ${abs}`);

  const indexPath = path.join(root, ".threadkeep", "index.json");
  let indexReal;
  try {
    indexReal = await fs.realpath(indexPath);
  } catch {
    throw new LibraryError(
      `no ${INDEX_REL} in ${abs}. Point --dir at the folder Threadkeep exports its memory to (the one that holds README.md, index.md and .threadkeep/).`
    );
  }
  if (!isInside(root, indexReal)) throw new LibraryError(`${INDEX_REL} points outside the folder: ${abs}`);
  const ist = await fs.stat(indexReal);
  if (!ist.isFile()) throw new LibraryError(`${INDEX_REL} is not a file in ${abs}`);
  if (ist.size > MAX_INDEX_BYTES) throw new LibraryError(`${INDEX_REL} is over 64 MB in ${abs}`);

  let index;
  try {
    index = JSON.parse((await readInside(root, INDEX_REL, { mdOnly: false, maxBytes: MAX_INDEX_BYTES })).text);
  } catch (e) {
    throw new LibraryError(`${INDEX_REL} is not valid JSON in ${abs} (${e.message})`);
  }
  if (!index || typeof index !== "object" || Array.isArray(index)) {
    throw new LibraryError(`${INDEX_REL} is not a JSON object in ${abs}`);
  }
  if (index.format !== "threadkeep-memory") {
    throw new LibraryError(`${INDEX_REL} is not a Threadkeep memory index (format must be "threadkeep-memory") in ${abs}`);
  }
  if (index.version !== 1) {
    throw new LibraryError(`${INDEX_REL} has version ${JSON.stringify(index.version)}; this server reads version 1. Update threadkeep-mcp.`);
  }
  if (!Array.isArray(index.chats)) throw new LibraryError(`${INDEX_REL} has no "chats" list in ${abs}`);

  const chats = [];
  const refused = [];
  const ids = new Set();
  let list = index.chats;
  if (list.length > MAX_CHATS) {
    warn(`index lists ${list.length} chats; only the first ${MAX_CHATS} are served`);
    list = list.slice(0, MAX_CHATS);
  }
  for (const entry of list) {
    const file = entry && typeof entry === "object" ? entry.file : undefined;
    if (!entry || typeof entry !== "object" || typeof entry.id !== "string" || entry.id === "") {
      refused.push({ file, reason: "entry has no id" });
      continue;
    }
    if (ids.has(entry.id)) {
      refused.push({ file, reason: `duplicate id ${JSON.stringify(entry.id)}` });
      continue;
    }
    try {
      const { size, mtimeMs } = await resolveInside(root, file);
      ids.add(entry.id);
      chats.push({ ...entry, size, mtimeMs });
    } catch (e) {
      if (!(e instanceof PathRefused)) throw e;
      refused.push({ file, reason: e.reason });
    }
  }
  for (const r of refused) warn(`refused index entry ${JSON.stringify(String(r.file))}: ${r.reason}`);
  return { root, index, chats, refused };
}

// ---------- projects (index.json 1.1, Threadkeep 3.0; plans/threadkeep-3/SPEC.md 7.1 and 7.3) ----------
// Reads the "projects" list next to the chats. Only what is listed is ever served: each project's
// Brief.md and the notes named in its "notes" list. Every path goes through the same shape check,
// realpath and path.relative test as chat files (paths.js), right before each read.
export const MAX_PROJECTS = 5000;
export const MAX_NOTES = 200;
export const MAX_NOTE_BYTES = 5 * 1024 * 1024;
export const MAX_BRIEF_BYTES = 1024 * 1024;
const NOTE_EXT = /\.(md|txt)$/i;
const one = (s) => typeof s === "string" && s.length > 0 && !s.includes("/");

// Returns { has: false } when index.json has no "projects" key (a folder from Threadkeep 2.x),
// else { has: true, projects: [{ id, name, dir, brief, updated, notes, chatIds }], byChat: Map }.
// Entries that break the shape are dropped with a warning, never served.
export function projectsFromIndex(index, { warn = () => {} } = {}) {
  if (!index || !Array.isArray(index.projects)) return { has: false, projects: [], byChat: new Map() };
  const projects = [];
  const ids = new Set();
  const dirs = new Set();
  for (const p of index.projects.slice(0, MAX_PROJECTS)) {
    const label = JSON.stringify(String(p && p.dir));
    if (!p || typeof p !== "object" || typeof p.id !== "string" || p.id === "" || ids.has(p.id)) { warn(`refused project entry ${label}: bad or duplicate id`); continue; }
    if (!one(p.dir)) { warn(`refused project entry ${label}: bad folder name`); continue; }
    try { checkRelativeShape(p.dir); } catch (e) { warn(`refused project entry ${label}: ${e.reason}`); continue; }
    const dkey = p.dir.toLowerCase();
    if (dirs.has(dkey)) { warn(`refused project entry ${label}: folder listed twice`); continue; }
    ids.add(p.id);
    dirs.add(dkey);
    const briefFile = `${p.dir}/Brief.md`;
    const brief = p.brief && typeof p.brief === "object" && p.brief.file === briefFile ? briefFile : null;
    if (!brief) warn(`project ${label}: brief entry is not ${JSON.stringify(briefFile)}, not served`);
    const notes = [];
    const seen = new Set();
    for (const n of Array.isArray(p.notes) ? p.notes.slice(0, MAX_NOTES) : []) {
      const f = n && typeof n === "object" ? n.file : undefined;
      const parts = typeof f === "string" ? f.split("/") : [];
      if (parts.length !== 3 || parts[0] !== p.dir || parts[1] !== "notes" || !one(parts[2]) || parts[2].startsWith(".") || !NOTE_EXT.test(parts[2]) || seen.has(f)) {
        warn(`project ${label}: refused note entry ${JSON.stringify(String(f))}`);
        continue;
      }
      try { checkRelativeShape(f); } catch (e) { warn(`project ${label}: refused note entry ${JSON.stringify(String(f))}: ${e.reason}`); continue; }
      seen.add(f);
      notes.push({ file: f, name: parts[2], bytes: Number.isInteger(n.bytes) && n.bytes >= 0 ? n.bytes : null });
    }
    projects.push({
      id: p.id,
      name: typeof p.name === "string" ? p.name.slice(0, 500) : "",
      dir: p.dir,
      brief,
      updated: typeof p.updated === "string" ? p.updated : "",
      notes,
      chatIds: new Set(),
    });
  }
  const byId = new Map(projects.map((p) => [p.id, p]));
  const byDir = new Map(projects.map((p) => [p.dir, p]));
  const byChat = new Map();
  for (const c of Array.isArray(index.chats) ? index.chats : []) {
    if (!c || typeof c !== "object" || typeof c.id !== "string") continue;
    let p = typeof c.project === "string" ? byId.get(c.project) : undefined;
    if (!p && typeof c.file === "string") {
      const parts = c.file.split("/");
      if (parts.length === 3 && parts[1] === "chats") p = byDir.get(parts[0]);
    }
    if (p) { p.chatIds.add(c.id); byChat.set(c.id, p.id); }
  }
  return { has: true, projects, byChat };
}

// Reads index.json again (same checks as openLibrary) and returns projectsFromIndex of it.
export async function readProjects(root, { warn = () => {} } = {}) {
  let index;
  try {
    index = JSON.parse((await readInside(root, INDEX_REL, { mdOnly: false, maxBytes: MAX_INDEX_BYTES })).text);
  } catch (e) {
    throw new LibraryError(`${INDEX_REL} cannot be read for projects (${e.message})`);
  }
  if (!index || index.format !== "threadkeep-memory" || index.version !== 1) throw new LibraryError(`${INDEX_REL} is not a version 1 Threadkeep memory index`);
  return projectsFromIndex(index, { warn });
}

// Reads a listed project file (Brief.md or a listed note) with the path checks of paths.js.
export async function readProjectFile(root, file, { note = false } = {}) {
  return readInside(root, file, { mdOnly: !note, maxBytes: note ? MAX_NOTE_BYTES : MAX_BRIEF_BYTES });
}
export async function statProjectFile(root, file, { note = false } = {}) {
  return resolveInside(root, file, { mdOnly: !note, maxBytes: note ? MAX_NOTE_BYTES : MAX_BRIEF_BYTES });
}
