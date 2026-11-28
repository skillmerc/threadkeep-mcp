import fs from "node:fs/promises";
import { constants as fsConstants } from "node:fs";
import path from "node:path";

export const MAX_FILE_BYTES = 25 * 1024 * 1024;

export class PathRefused extends Error {
  constructor(reason, file) {
    super(`${reason}: ${JSON.stringify(String(file))}`);
    this.reason = reason;
    this.file = file;
  }
}

// Shape check on an index.json "file" value, before touching the disk.
// Index paths are always relative and "/"-separated (MEMORY-SPEC 2.2), so a
// backslash, a drive letter, a leading slash, an empty, "." or ".." segment,
// or a NUL byte is refused on every OS.
// Windows names that point somewhere else are refused on every OS too (task 2020).
// The spec's file names never hold them (MEMORY-SPEC 2.2: zip-export safeStem drops
// control and reserved characters, device names and trailing dots or spaces):
//   ":"                another drive ("D:x.md") or an alternate data stream ("a.md:b.md")
//   < > " | ? * and control characters, which Windows does not allow in a name
//   a trailing dot or space, which Windows drops ("claude./a.md" opens "claude/a.md")
//   an 8.3 short name ("MEMORY~1"), an alias whose long name no check has seen
//   a device name (CON, PRN, AUX, NUL, COM1-9, LPT1-9), with or without an extension
const WIN_DEVICE = /^(con|prn|aux|nul|com[0-9\u00b9\u00b2\u00b3]|lpt[0-9\u00b9\u00b2\u00b3]|conin\$|conout\$)\s*(\..*)?$/i;
const WIN_SHORT = /^([^\s.]*~[0-9]+)(\.[^\s.]{0,3})?$/;
export function checkRelativeShape(file) {
  if (typeof file !== "string" || file.length === 0) throw new PathRefused("not a path", file);
  if (file.length > 1024) throw new PathRefused("path too long", file.slice(0, 64));
  if (file.includes("\0")) throw new PathRefused("NUL in path", file);
  if (file.includes("\\")) throw new PathRefused("backslash in path", file);
  if (/^[A-Za-z]:/.test(file)) throw new PathRefused("drive letter path", file);
  if (path.posix.isAbsolute(file) || path.win32.isAbsolute(file)) throw new PathRefused("absolute path", file);
  if (file.includes(":")) throw new PathRefused("colon in path (drive or data stream)", file);
  if (/[\u0001-\u001f<>"|?*]/.test(file)) throw new PathRefused("character not allowed in a Windows name", file);
  const segments = file.split("/");
  for (const s of segments) {
    if (s === "" || s === "." || s === "..") throw new PathRefused("bad path segment", file);
    if (/[. ]$/.test(s)) throw new PathRefused("trailing dot or space in path", file);
    const short = WIN_SHORT.exec(s);
    if (short && short[1].length <= 8) throw new PathRefused("8.3 short name in path", file);
    if (WIN_DEVICE.test(s)) throw new PathRefused("Windows device name in path", file);
  }
  return segments;
}

// True when real (already realpath-ed) is strictly inside rootReal.
// Uses path.relative, never a string prefix, so "<dir>-old" is outside.
export function isInside(rootReal, real) {
  const rel = path.relative(rootReal, real);
  if (rel === "" || path.isAbsolute(rel)) return false;
  return rel !== ".." && !rel.startsWith(".." + path.sep);
}

// Resolve an index.json entry to a real file inside the folder.
// Follows symlinks with realpath and refuses anything that lands outside,
// is not a regular file, is not .md (when mdOnly), or is over the size cap.
// Call it again right before each read (M-09): the folder can change.
export async function resolveInside(rootReal, file, { mdOnly = true, maxBytes = MAX_FILE_BYTES } = {}) {
  const segments = checkRelativeShape(file);
  if (mdOnly && !file.endsWith(".md")) throw new PathRefused("not a .md file", file);
  const joined = path.join(rootReal, ...segments);
  let real;
  try {
    real = await fs.realpath(joined);
  } catch (e) {
    if (e && e.code === "ENOENT") throw new PathRefused("file not found", file);
    throw new PathRefused(`cannot resolve (${e && e.code ? e.code : "error"})`, file);
  }
  if (!isInside(rootReal, real)) throw new PathRefused("outside the folder", file);
  let st;
  try {
    st = await fs.stat(real);
  } catch (e) {
    throw new PathRefused(`cannot read (${e && e.code ? e.code : "error"})`, file);
  }
  if (!st.isFile()) throw new PathRefused("not a regular file", file);
  if (st.nlink > 1) throw new PathRefused("hard-linked file, refused", file);
  if (st.size > maxBytes) throw new PathRefused(`over ${Math.round(maxBytes / 1048576)} MB, skipped`, file);
  return { real, size: st.size, mtimeMs: st.mtimeMs, dev: st.dev, ino: st.ino };
}

// Read an index.json entry as UTF-8 text, checking it again first.
// resolveInside runs right before the read (the folder can change while the
// server runs). The file is then opened without following a final symlink and
// its open handle must be the same file (device and inode) that resolveInside
// checked, so a swap between the check and the read is refused too.
export async function readInside(rootReal, file, opts = {}) {
  const checked = await resolveInside(rootReal, file, opts);
  const maxBytes = opts.maxBytes ?? MAX_FILE_BYTES;
  const flags = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);
  let fh;
  try {
    fh = await fs.open(checked.real, flags);
  } catch (e) {
    throw new PathRefused(`cannot open (${e && e.code ? e.code : "error"})`, file);
  }
  try {
    const st = await fh.stat();
    if (!st.isFile()) throw new PathRefused("not a regular file", file);
    if (st.dev !== checked.dev || st.ino !== checked.ino) throw new PathRefused("file changed while being checked", file);
    if (st.nlink > 1) throw new PathRefused("hard-linked file, refused", file);
    if (st.size > maxBytes) throw new PathRefused(`over ${Math.round(maxBytes / 1048576)} MB, skipped`, file);
    const buf = Buffer.alloc(st.size);
    let got = 0;
    while (got < st.size) {
      const { bytesRead } = await fh.read(buf, got, st.size - got, got);
      if (bytesRead === 0) break;
      got += bytesRead;
    }
    return { text: buf.subarray(0, got).toString("utf8"), size: got, mtimeMs: st.mtimeMs };
  } finally {
    await fh.close();
  }
}
