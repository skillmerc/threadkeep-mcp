// The one way readers open a source file: inside the tool's own folder, never
// a credential file, never through a symlink that leaves the folder, never a
// file over the size cap. Read-only.

import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import readline from "node:readline";

export const MAX_SOURCE_BYTES = 200 * 1024 * 1024;

// Credential and sign-in files no reader may open, matched on the file name.
export const DENY_NAMES = [
  /^\.credentials/i,
  /^auth\.json$/i,
  /token/i,
  /secret/i,
  /cookie/i,
  /keychain/i,
  /^config\.toml$/i,
  /^mcp\.json$/i,
  /^cli-config\.json$/i,
  /\.vscdb$/i,
  /^\.env/i,
  /^\.npmrc$/i,
  /^\.netrc$/i,
  /\.pem$/i,
  /^id_(?:rsa|dsa|ecdsa|ed25519)/i,
];
// Folders no reader may go into (macOS keychains and the like).
const DENY_DIRS = [/^keychains?$/i];

export class SourceRefused extends Error {
  // reason: "denied", "outside", "not-a-file", "too-big", "missing"
  constructor(reason, file) {
    super(`refused ${reason}: ${path.basename(String(file))}`);
    this.name = "SourceRefused";
    this.reason = reason;
  }
}

export function isDeniedPath(file) {
  const parts = path.resolve(String(file)).split(path.sep).filter(Boolean);
  const name = parts[parts.length - 1] || "";
  if (DENY_NAMES.some((re) => re.test(name))) return true;
  return parts.slice(0, -1).some((p) => DENY_DIRS.some((re) => re.test(p)));
}

export function isInsideDir(root, p) {
  const rel = path.relative(root, p);
  return rel === "" || (!!rel && !rel.startsWith("..") && !path.isAbsolute(rel));
}

// Returns the real path of a regular file inside root, or throws SourceRefused.
export async function checkSource(root, file, { maxBytes = MAX_SOURCE_BYTES } = {}) {
  const abs = path.resolve(root, String(file));
  if (isDeniedPath(abs)) throw new SourceRefused("denied", abs);
  if (!isInsideDir(path.resolve(root), abs)) throw new SourceRefused("outside", abs);
  let realRoot, real;
  try {
    realRoot = await fs.realpath(root);
    real = await fs.realpath(abs);
  } catch {
    throw new SourceRefused("missing", abs);
  }
  if (!isInsideDir(realRoot, real)) throw new SourceRefused("outside", abs);
  if (isDeniedPath(real)) throw new SourceRefused("denied", abs);
  const st = await fs.stat(real);
  if (!st.isFile()) throw new SourceRefused("not-a-file", abs);
  if (st.size > maxBytes) throw new SourceRefused("too-big", abs);
  return real;
}

// Opens a checked source file read-only.
export async function openSource(root, file, opts) {
  const real = await checkSource(root, file, opts);
  return fs.open(real, "r");
}

// Streams a checked source file line by line (JSON Lines transcripts).
export async function* readSourceLines(root, file, opts) {
  const real = await checkSource(root, file, opts);
  const stream = createReadStream(real, { encoding: "utf8" });
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) yield line;
  } finally {
    rl.close();
    stream.destroy();
  }
}
