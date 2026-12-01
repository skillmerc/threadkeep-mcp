// Readers turn one tool's local session files into sessions. Interface:
//
//   {
//     id: "claude-code",            site id written into the import file
//     label: "Claude Code",         plain text name, never a logo
//     hint: "~/.claude/projects",   where the tool keeps its sessions
//     locate(home) -> folder path   the only folder the reader may read
//     minNode: "22.13.0" | undefined
//     built: boolean
//     async scan({ root, since, open }) -> {
//       sessions: [{ id, title, cwd, created, updated, toolVersion,
//                    messages: [{ role: "user" | "assistant", text, tools?: [names] }] }],
//       total,        session files looked at
//       unreadable,   session files that did not parse
//       version       newest tool version seen ("" when unknown)
//     }
//   }
//
// "open" is the shared opener in paths.js (deny list, symlink and size
// checks); a reader opens nothing any other way. Readers keep only typed user
// turns and assistant text; redaction happens after, in the command.

import path from "node:path";
import { CODEX_READER } from "./codex.js";
import { CURSOR_READER } from "./cursor.js";
import { claudeCode } from "./claude-code.js";
import { opencode } from "./opencode.js";

export class ReaderNotBuilt extends Error {}

function stub(id, label, hint, rel, extra = {}) {
  return {
    id,
    label,
    hint,
    locate: (home) => path.join(home, ...rel),
    built: false,
    async scan() {
      throw new ReaderNotBuilt(`${label} reader not built yet`);
    },
    ...extra,
  };
}

export const READERS = {
  "claude-code": claudeCode,
  codex: CODEX_READER,
  cursor: CURSOR_READER,
  opencode,
};

export const TOOLS = Object.keys(READERS);
