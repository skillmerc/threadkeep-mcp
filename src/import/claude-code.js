// Claude Code reader: ~/.claude/projects/<slug>/<session id>.jsonl, one JSON
// record per line.
//
// Keeps: user turns the person typed (plain text, text items, pictures as
// "[Picture]") and the "text" items of assistant replies.
// Drops: tool results, thinking, tool calls (only their names are kept, for
// --tool-notes), meta and compact-summary turns, sidechain turns, synthetic
// and API error replies, interrupt markers, wrapper turns such as
// <command-name> or <local-command-stdout>, <system-reminder> blocks inside a
// typed turn, and every other record type (request records, the system
// prompt and tool definitions, file history, settings).
// Never read: anything below a session's own folder (helper transcripts,
// tool results), memory notes, and any file outside ~/.claude/projects.
//
// Only "type", "message.role", "message.content[].type/text/name", "cwd",
// "timestamp", "sessionId", "version", "isSidechain", "isMeta",
// "isCompactSummary", "isApiErrorMessage", "message.model", "aiTitle" and
// "customTitle" are read; every other key is ignored.

import fs from "node:fs/promises";
import path from "node:path";
import { SourceRefused } from "./paths.js";

// Turns made by Claude Code, not typed by the person: dropped when the text
// starts with one of these tags. The same blocks inside a typed turn are cut.
export const WRAPPER_TAGS = [
  "task-notification",
  "command-name",
  "command-message",
  "command-args",
  "command-contents",
  "local-command-stdout",
  "local-command-stderr",
  "local-command-caveat",
  "bash-input",
  "bash-stdout",
  "bash-stderr",
  "system-reminder",
  "user-prompt-submit-hook",
  "user-memory-input",
  "ide_opened_file",
  "ide_selection",
  "ide_diagnostics",
];
const TAGS = WRAPPER_TAGS.map((t) => t.replace(/[-_]/g, (c) => `\\${c}`)).join("|");
const STARTS_WITH_WRAPPER = new RegExp(`^\\s*<(?:${TAGS})(?:\\s[^>]*)?>`);
const WRAPPER_BLOCK = new RegExp(`<(${TAGS})(?:\\s[^>]*)?>[\\s\\S]*?</\\1>`, "g");
const PASTE_BLOCK = /<pasted_content(?:\s[^>]*)?>([\s\S]*?)<\/pasted_content>/g;
const INTERRUPTED = /^\s*\[Request interrupted by user[^\]]*\]\s*$/;

function words(s) {
  const m = String(s).match(/\S+/g);
  return m ? m.length : 0;
}

// Text the person typed, or "" when the text is not theirs.
export function typedText(raw) {
  let text = String(raw ?? "");
  if (STARTS_WITH_WRAPPER.test(text)) return "";
  if (INTERRUPTED.test(text)) return "";
  text = text.replace(WRAPPER_BLOCK, "");
  text = text.replace(PASTE_BLOCK, (_, body) => `[Pasted text, about ${words(body).toLocaleString("en-US")} words, not imported]`);
  return text.trim();
}

function userMessage(rec) {
  const content = rec.message?.content;
  if (typeof content === "string") {
    const text = typedText(content);
    return text ? { role: "user", text } : null;
  }
  if (!Array.isArray(content)) return null;
  // A tool result turn is never typed by the person.
  if (content.some((it) => it && it.type === "tool_result")) return null;
  const parts = [];
  for (const it of content) {
    if (!it || typeof it !== "object") continue;
    if (it.type === "text") {
      const t = typedText(it.text);
      if (t) parts.push(t);
    } else if (it.type === "image") {
      parts.push("[Picture]");
    }
  }
  // Pictures alone still count as a typed turn; nothing at all does not.
  return parts.length ? { role: "user", text: parts.join("\n\n") } : null;
}

function assistantMessage(rec) {
  if (rec.isApiErrorMessage || rec.message?.model === "<synthetic>") return null;
  const content = rec.message?.content;
  if (typeof content === "string") return content.trim() ? { role: "assistant", text: content.trim() } : null;
  if (!Array.isArray(content)) return null;
  const texts = [];
  const tools = [];
  for (const it of content) {
    if (!it || typeof it !== "object") continue;
    if (it.type === "text" && typeof it.text === "string" && it.text.trim()) texts.push(it.text.trim());
    else if (it.type === "tool_use" && typeof it.name === "string" && it.name) tools.push(it.name);
    // thinking, redacted_thinking and anything else: dropped
  }
  if (!texts.length && !tools.length) return null;
  const m = { role: "assistant", text: texts.join("\n\n") };
  if (tools.length) m.tools = tools;
  return m;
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

// Reads one session file. Returns { session, lines, broken }.
export async function readSession(lines, rel, stem) {
  const s = { id: stem, title: "", cwd: "", created: "", updated: "", toolVersion: "", messages: [] };
  let aiTitle = "";
  let customTitle = "";
  let firstCwd = "";
  let userCwd = "";
  let count = 0;
  let broken = 0;
  let minT = Infinity;
  let maxT = -Infinity;
  for await (const line of lines(rel)) {
    if (!line.trim()) continue;
    count++;
    let rec;
    try {
      rec = JSON.parse(line);
    } catch {
      broken++;
      continue;
    }
    if (!rec || typeof rec !== "object" || Array.isArray(rec)) {
      broken++;
      continue;
    }
    if (typeof rec.timestamp === "string") {
      const t = Date.parse(rec.timestamp);
      if (!Number.isNaN(t)) {
        if (t < minT) minT = t;
        if (t > maxT) maxT = t;
      }
    }
    if (typeof rec.version === "string" && /^\d/.test(rec.version)) s.toolVersion = newerVersion(s.toolVersion, rec.version);
    if (typeof rec.cwd === "string" && rec.cwd && !firstCwd) firstCwd = rec.cwd;
    if (rec.type === "ai-title" && typeof rec.aiTitle === "string" && rec.aiTitle.trim()) aiTitle = rec.aiTitle;
    if (rec.type === "custom-title" && typeof rec.customTitle === "string" && rec.customTitle.trim()) customTitle = rec.customTitle;
    if (rec.type !== "user" && rec.type !== "assistant") continue;
    if (rec.isSidechain) continue;
    if (rec.type === "user") {
      if (rec.isMeta || rec.isCompactSummary) continue;
      const m = userMessage(rec);
      if (!m) continue;
      if (!userCwd && typeof rec.cwd === "string" && rec.cwd) userCwd = rec.cwd;
      s.messages.push(m);
    } else {
      const m = assistantMessage(rec);
      if (m) s.messages.push(m);
    }
  }
  s.title = (customTitle || aiTitle).replace(/\s+/g, " ").trim();
  s.cwd = userCwd || firstCwd;
  if (minT !== Infinity) {
    s.created = new Date(minT).toISOString();
    s.updated = new Date(maxT).toISOString();
  }
  return { session: s, lines: count, broken };
}

async function sessionFiles(root) {
  const out = [];
  let slugs;
  try {
    slugs = await fs.readdir(root, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const d of slugs) {
    // Real folders only: a symlinked folder is not followed.
    if (!d.isDirectory()) continue;
    let entries;
    try {
      entries = await fs.readdir(path.join(root, d.name), { withFileTypes: true });
    } catch {
      continue;
    }
    for (const f of entries) {
      // Only <slug>/<id>.jsonl: subfolders (helper transcripts, tool results, memory notes) are never entered.
      if (!f.isFile() || !f.name.endsWith(".jsonl")) continue;
      out.push({ rel: path.join(d.name, f.name), stem: f.name.slice(0, -".jsonl".length) });
    }
  }
  return out.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

export const claudeCode = {
  id: "claude-code",
  label: "Claude Code",
  hint: "~/.claude/projects",
  locate: (home) => path.join(home, ".claude", "projects"),
  built: true,
  // ctx: { root, since, open, lines, check } from the command.
  async scan({ root, since, lines, check }) {
    const cutoff = since instanceof Date ? since.getTime() : -Infinity;
    const sessions = [];
    let total = 0;
    let unreadable = 0;
    let records = 0;
    let unreadableLines = 0;
    let tooBig = 0;
    let refused = 0;
    let older = 0;
    let version = "";
    for (const f of await sessionFiles(root)) {
      let real;
      try {
        real = await check(f.rel);
      } catch (e) {
        // Too big, a credential name, or a symlink out of the folder: skipped, not a format problem.
        if (e instanceof SourceRefused && e.reason === "too-big") tooBig++;
        else if (e instanceof SourceRefused && e.reason !== "missing") refused++;
        else {
          total++;
          unreadable++;
        }
        continue;
      }
      // A file not written to since the cutoff cannot hold a newer turn.
      try {
        const st = await fs.stat(real);
        if (st.mtimeMs < cutoff) {
          older++;
          continue;
        }
      } catch {
        // read it anyway; the opener checks again
      }
      total++;
      let r;
      try {
        r = await readSession(lines, f.rel, f.stem);
      } catch {
        unreadable++;
        continue;
      }
      records += r.lines;
      unreadableLines += r.broken;
      if (r.lines > 0 && r.broken === r.lines) {
        unreadable++;
        continue;
      }
      version = newerVersion(version, r.session.toolVersion);
      sessions.push(r.session);
    }
    return { sessions, total, unreadable, version, records, unreadableLines, skipped: { tooBig, refused, older } };
  },
};
