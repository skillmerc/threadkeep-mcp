import fs from "node:fs/promises";
import path from "node:path";
import { resolveInside, readInside, isInside, PathRefused } from "./paths.js";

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
