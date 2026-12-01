// threadkeep-mcp import <tool> ...: reads one tool's local coding sessions and
// writes one import file per session into <Threadkeep folder>/.threadkeep/inbox/.
// Every line goes to stderr. Exit codes: 0 done, 2 nothing found,
// 3 bad arguments, 4 format changed, 5 cannot write.
//
// This module is never loaded by the MCP server; the bin loads it only for
// the "import" subcommand.

import fs from "node:fs/promises";
import { statSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { READERS, TOOLS, ReaderNotBuilt } from "./readers.js";
import { redact, describeKinds, addKinds } from "./redact.js";
import { buildImportFile, INBOX_DIR } from "./file.js";
import { repoOf } from "./repo.js";
import { openSource, readSourceLines, checkSource, isInsideDir } from "./paths.js";

export const EXIT = { DONE: 0, NOTHING: 2, BAD_ARGS: 3, FORMAT: 4, CANNOT_WRITE: 5 };

export const IMPORT_USAGE = `Usage: threadkeep-mcp import <tool> [options]

Reads the coding sessions a tool keeps on this computer and writes one import
file per session into your Threadkeep folder (.threadkeep/inbox/). Then open
the Threadkeep library and press Review and import.

Tools: claude-code, codex, cursor, opencode

Options:
  --dir <folder>        your Threadkeep folder (default ~/Documents/Threadkeep)
  --out <folder>        write the files to this folder instead
  --project "<name>"    the Threadkeep project to put the sessions in
  --folder "<name>"     the folder inside the project (default: the tool's name;
                        "repo" uses the repo name)
  --no-folder           put the sessions in the project itself
  --repo <path>|all     only sessions from this repo (default: the repo you are in)
  --since 7d|<date>     only sessions updated since then (default 7d)
  --session <id>        only this session
  --file <chat.md>      cursor only: a chat saved with Cursor's Export Chat
  --tool-notes          end each answer with the names of the tools it used
  --dry-run             write nothing, show what would be written
  --help                show this help

Nothing is sent anywhere. Credential files are never read. Text that looks
like a password or key is removed before anything is written.
Exit codes: 0 done, 2 nothing found, 3 bad arguments, 4 format changed, 5 cannot write.`;

class UsageError extends Error {}

const VALUE_FLAGS = ["--dir", "--out", "--project", "--folder", "--repo", "--since", "--session", "--file"];
const BOOL_FLAGS = { "--no-folder": "noFolder", "--dry-run": "dryRun", "--tool-notes": "toolNotes", "--help": "help", "-h": "help" };

export function parseImportArgs(argv) {
  const opts = { tool: null, repo: ".", since: "7d", noFolder: false, dryRun: false, toolNotes: false, help: false };
  const seen = new Set();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    let flag = a;
    let value;
    const eq = a.indexOf("=");
    if (a.startsWith("--") && eq > 0) {
      flag = a.slice(0, eq);
      value = a.slice(eq + 1);
    }
    if (VALUE_FLAGS.includes(flag)) {
      if (seen.has(flag)) throw new UsageError(`${flag} given twice`);
      seen.add(flag);
      if (value === undefined) {
        if (i + 1 >= argv.length || /^--?[a-z]/.test(argv[i + 1])) throw new UsageError(`${flag} needs a value`);
        value = argv[++i];
      }
      if (String(value).trim() === "" && flag !== "--project") throw new UsageError(`${flag} is empty`);
      opts[flag.slice(2)] = value;
    } else if (flag in BOOL_FLAGS && value === undefined) {
      opts[BOOL_FLAGS[flag]] = true;
    } else if (!a.startsWith("-") && opts.tool === null) {
      opts.tool = a;
    } else {
      throw new UsageError(`unknown argument: ${a}`);
    }
  }
  if (opts.help) return opts;
  if (opts.tool === null) throw new UsageError("missing tool: claude-code, codex, cursor or opencode");
  if (!TOOLS.includes(opts.tool)) throw new UsageError(`unknown tool: ${opts.tool} (use claude-code, codex, cursor or opencode)`);
  if (opts.noFolder && opts.folder !== undefined) throw new UsageError("use --folder or --no-folder, not both");
  if (opts.dir !== undefined && opts.out !== undefined) throw new UsageError("use --dir or --out, not both");
  if (opts.file !== undefined && opts.tool !== "cursor") throw new UsageError("--file works only with cursor (a chat saved with Cursor's Export Chat)");
  opts.sinceInfo = parseSince(opts.since);
  return opts;
}

// "7d", "12h", "2w" or "2026-11-01" -> { ms or date, label }
export function parseSince(s) {
  const m = /^(\d{1,4})([dhw])$/.exec(String(s));
  if (m) {
    const n = Number(m[1]);
    if (n < 1) throw new UsageError("--since must be at least 1");
    const unit = { d: ["day", 86400000], h: ["hour", 3600000], w: ["week", 7 * 86400000] }[m[2]];
    return { ms: n * unit[1], label: `the last ${n} ${unit[0]}${n === 1 ? "" : "s"}`, short: `last ${n} ${unit[0]}${n === 1 ? "" : "s"}` };
  }
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s));
  if (d) {
    const date = new Date(`${s}T00:00:00Z`);
    if (!Number.isNaN(date.getTime()) && date.toISOString().startsWith(s)) {
      return { date, label: `since ${s}`, short: `since ${s}` };
    }
  }
  throw new UsageError("--since takes a time like 7d, 12h or 2w, or a date like 2026-11-01");
}

function plural(n, one, many) {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

function nodeAtLeast(have, want) {
  const a = String(have).replace(/^v/, "").split(".").map(Number);
  const b = String(want).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((a[i] || 0) !== (b[i] || 0)) return (a[i] || 0) > (b[i] || 0);
  }
  return true;
}

function words(text) {
  const m = String(text).match(/\S+/g);
  return m ? m.length : 0;
}

function isFile(p) {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

function isDir(p) {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

// deps: { cwd, home, write(line), readers, now, nodeVersion, random }
export async function runImport(argv, deps = {}) {
  const cwd = deps.cwd ?? process.cwd();
  const home = deps.home ?? os.homedir();
  const say = deps.write ?? ((line) => process.stderr.write(line + "\n"));
  const readers = deps.readers ?? READERS;
  const now = deps.now ?? Date.now();
  const nodeVersion = deps.nodeVersion ?? process.versions.node;
  const tilde = (p) => (p === home ? "~" : p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p);

  let opts;
  try {
    opts = parseImportArgs(argv);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    say(`threadkeep-mcp import: ${e.message}`);
    say("Run threadkeep-mcp import --help for the options.");
    return EXIT.BAD_ARGS;
  }
  if (opts.help) {
    say(IMPORT_USAGE);
    return EXIT.DONE;
  }

  const reader = readers[opts.tool];
  if (!reader.built) {
    say(`${reader.label} import: reader not built yet. Nothing was read or written.`);
    return EXIT.NOTHING;
  }
  if (reader.minNode && !nodeAtLeast(nodeVersion, reader.minNode)) {
    say(`${reader.label} import needs Node ${reader.minNode.replace(/\.0$/, "")} or newer (you have ${nodeVersion}). Claude Code, Codex and Cursor work on Node 20.`);
    return EXIT.BAD_ARGS;
  }

  // Where the files go.
  let base;
  let target;
  if (opts.out !== undefined) {
    target = path.resolve(cwd, opts.out);
    base = target;
  } else if (opts.dir !== undefined) {
    base = path.resolve(cwd, opts.dir);
    if (!isFile(path.join(base, ".threadkeep", "index.json"))) {
      say(`${tilde(base)} is not a Threadkeep folder (it has no .threadkeep/index.json). Turn on the memory folder in Threadkeep, or pass --out <folder> to write the files somewhere else.`);
      return EXIT.BAD_ARGS;
    }
    target = path.join(base, ...INBOX_DIR);
  } else {
    base = path.join(home, "Documents", "Threadkeep");
    if (!isFile(path.join(base, ".threadkeep", "index.json"))) {
      say("No Threadkeep folder found. Turn on the memory folder in Threadkeep, or pass --dir <folder>, or --out <folder> to write the files somewhere else.");
      return EXIT.CANNOT_WRITE;
    }
    target = path.join(base, ...INBOX_DIR);
  }

  const repo = opts.repo === "all" || opts.file !== undefined ? null : repoOf(path.resolve(cwd, opts.repo));
  const since = opts.sinceInfo;
  // A file the user names is read whatever its date or folder.
  const cutoff = opts.file !== undefined ? 0 : since.date ? since.date.getTime() : now - since.ms;

  const root = reader.locate(home);
  if (opts.file === undefined && !isDir(root)) {
    say(`${reader.label} keeps its sessions in ${reader.hint}. That folder is not on this computer.`);
    return EXIT.NOTHING;
  }

  let scan;
  try {
    if (opts.file !== undefined) {
      const file = path.resolve(cwd, opts.file);
      const dir = path.dirname(file);
      scan = await reader.scanExports({ files: [file], open: (f, o) => openSource(dir, f, o) });
    } else scan = await reader.scan({
      root,
      since: new Date(cutoff),
      open: (file, o) => openSource(root, file, o),
      lines: (file, o) => readSourceLines(root, file, o),
      check: (file, o) => checkSource(root, file, o),
    });
  } catch (e) {
    if (e instanceof ReaderNotBuilt) {
      say(`${reader.label} import: reader not built yet. Nothing was read or written.`);
      return EXIT.NOTHING;
    }
    throw e;
  }
  const total = scan.total ?? scan.sessions.length;
  const unreadable = scan.unreadable ?? 0;
  const tooBig = scan.skipped?.tooBig ?? 0;
  // Said after the header line (or before "No ... sessions").
  const skipLines = [...(tooBig > 0 ? [`  Skipped ${tooBig} ${tooBig === 1 ? "session" : "sessions"} over 200 MB.`] : []), ...(scan.notes ?? []).map((n) => `  ${n}`)];
  if (unreadable > 0) {
    say(`${reader.label} changed its session format (version ${scan.version || "unknown"}). ${unreadable} of ${total} sessions could not be read. Update threadkeep-mcp; if it still fails, tell us from the help page.`);
    if (unreadable * 2 > total) return EXIT.FORMAT;
  }

  const timeOf = (s) => {
    const t = new Date(s.updated || s.created || 0).getTime();
    return Number.isNaN(t) ? 0 : t;
  };
  const found = scan.sessions.filter(
    (s) =>
      timeOf(s) >= cutoff &&
      (opts.session === undefined || String(s.id) === opts.session) &&
      (repo === null || repoOf(s.cwd || "").id === repo.id),
  );

  const where = repo ? ` in ${repo.name}` : "";
  if (found.length === 0) {
    const tryLine = repo ? "Try --since 30d or --repo all." : "Try --since 30d.";
    for (const l of skipLines) say(l.trim());
    say(`No ${reader.label} sessions${where} from ${since.label}. ${tryLine}`);
    return EXIT.NOTHING;
  }

  const files = [];
  const kinds = {};
  let redacted = 0;
  let wordCount = 0;
  for (const s of found) {
    let n = 0;
    const messages = (s.messages || []).map((m) => {
      const r = redact(m.text);
      n += r.count;
      addKinds(kinds, r.kinds);
      return { role: m.role, text: r.text, tools: m.tools };
    });
    const t = redact(s.title || "");
    n += t.count;
    addKinds(kinds, t.kinds);
    let title = t.text.replace(/\s+/g, " ").trim();
    const sRepo = repoOf(s.cwd || "");
    const folder = opts.noFolder ? "" : opts.folder === "repo" ? sRepo.name : opts.folder !== undefined ? opts.folder : reader.label;
    const session = {
      id: `${reader.id}:${s.id}`,
      site: reader.id,
      siteName: reader.label,
      title,
      project: opts.project ?? "",
      folder,
      repo: sRepo.name,
      repoId: sRepo.id,
      created: s.created,
      updated: s.updated,
      toolVersion: s.toolVersion,
      redacted: n,
      messages,
    };
    const built = buildImportFile(session, { toolNotes: opts.toolNotes, random: deps.random });
    if (built.messages.length === 0) continue;
    if (!title) {
      const first = built.messages.find((m) => m.role === "user") || built.messages[0];
      title = first.text.replace(/\s+/g, " ").trim().slice(0, 80);
      session.title = title;
      Object.assign(built, buildImportFile(session, { toolNotes: opts.toolNotes, random: deps.random }));
    }
    redacted += n;
    const w = built.messages.reduce((sum, m) => sum + words(m.text), 0);
    wordCount += w;
    files.push({ ...built, title, words: w, redacted: n });
  }

  const header = `Threadkeep import: ${reader.label}, ${repo ? `repo ${repo.name}` : "all repos"}, ${since.short}`;
  say(header);
  for (const l of skipLines) say(l);
  const empty = found.length - files.length;
  say(`  ${plural(found.length, "session", "sessions")} found, ${files.length.toLocaleString("en-US")} with messages, ${empty.toLocaleString("en-US")} empty (skipped)`);
  if (files.length === 0) return EXIT.NOTHING;
  say(`  ${plural(files.length, "session", "sessions")}, ${plural(wordCount, "word", "words")} kept (tool output and file contents left out)`);
  say(redacted > 0 ? `  ${plural(redacted, "secret", "secrets")} removed: ${describeKinds(kinds)}` : "  No secrets removed.");

  if (opts.dryRun) {
    for (const f of files) {
      const t = f.title.length > 50 ? f.title.slice(0, 49) + "..." : f.title;
      const extra = f.redacted ? `, ${plural(f.redacted, "secret", "secrets")} removed` : "";
      say(`  ${f.name}  "${t}"  ${plural(f.messages.length, "message", "messages")}, ${plural(f.words, "word", "words")}${extra}`);
    }
    say(`Dry run: nothing was written. Without --dry-run this writes ${plural(files.length, "file", "files")} to ${tilde(target)}`);
    return EXIT.DONE;
  }

  try {
    await writeAll(base, target, files);
  } catch (e) {
    say(`Could not write to ${tilde(target)}: ${e.code || e.message}. Nothing more was written.`);
    return EXIT.CANNOT_WRITE;
  }
  say(`Wrote ${plural(files.length, "file", "files")} to ${tilde(target)}`);
  say("Next: open the Threadkeep library and press Review and import.");
  say("The redaction is careful but not perfect. Open a file before you share it with anyone.");
  return EXIT.DONE;
}

// Writes only inside target, which must stay inside base after symlinks are
// followed. Each file goes to a temporary name first and is renamed over the
// old copy, so a symlink at the file name is replaced, never followed.
async function writeAll(base, target, files) {
  await fs.mkdir(target, { recursive: true });
  const realBase = await fs.realpath(base);
  const realTarget = await fs.realpath(target);
  if (!isInsideDir(realBase, realTarget)) {
    const e = new Error("the inbox folder points outside the Threadkeep folder");
    e.code = "the inbox folder points outside the Threadkeep folder";
    throw e;
  }
  for (const f of files) {
    const final = path.join(realTarget, f.name);
    const tmp = path.join(realTarget, `.${f.name}.${process.pid}.tmp`);
    await fs.writeFile(tmp, f.text, { encoding: "utf8", flag: "wx", mode: 0o600 });
    await fs.rename(tmp, final);
  }
}

export async function main(argv) {
  return runImport(argv);
}

export { UsageError };
