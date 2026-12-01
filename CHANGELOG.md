# Changelog

All notable changes to threadkeep-mcp. Made by SKILLMERC.

## 0.3.0

New: `threadkeep-mcp import <tool>` copies the coding sessions that Claude Code, Codex, Cursor or opencode keep on your computer into your Threadkeep folder, so the Threadkeep library page (Threadkeep 3.1) can put them in a project next to your web chats. It writes one import file per session into `.threadkeep/inbox/` (or any folder with `--out`), and runs only when you type it.

- Claude Code: the session files in `~/.claude/projects`. Codex: `~/.codex/sessions` and `~/.codex/archived_sessions`, both rollout layouts, the paginated history of Codex 0.172, and compressed sessions on Node 22.15 or newer; sessions Codex copied in from other tools are skipped. Cursor: the agent transcripts in `~/.cursor/projects`, or a chat saved with Cursor's Export Chat (`--file`); Cursor's internal chat database is never opened. opencode 1.2 or newer: `~/.local/share/opencode/opencode.db`, read-only, only its project, session, message and part tables (Node 22.13 or newer).
- Keeps your messages and the text of the answers, code blocks included. Leaves out tool calls and their output, file contents, reasoning and the turns a tool adds by itself.
- Removes the secrets it recognises (API keys, tokens, private keys, auth headers, `.env` values, passwords in links) before anything is written, and says how many of each kind.
- Options: `--dir`, `--out`, `--project`, `--folder` / `--no-folder`, `--repo`, `--since` (default 7 days), `--session`, `--file` (Cursor), `--tool-notes`, `--dry-run` (writes nothing, prints counts). Exit codes: 0 done, 2 nothing found, 3 bad arguments, 4 format changed, 5 cannot write.
- Works the same on Windows, macOS and Linux: paths are shown with your computer's own separator, and on Windows a Cursor project folder is found from a folder name that starts with the drive letter.
- Makes no network call, never reads sign-in or settings files (`.credentials.json`, `auth.json`, `config.toml` and the like), and never changes the tools' own files.

Unchanged: the MCP server and its six tools. The server never loads the import code, stays read-only and makes no network call.

Made by SKILLMERC. Claude Code, Codex, Cursor and opencode are named only to say which files the command reads; threadkeep-mcp is not made by, endorsed by or affiliated with their makers.

## 0.2.0

New: the Threadkeep 3.0 projects.

- `list_projects { limit? }`: the projects in the memory folder, newest first, with id, name, number of chats, last update, brief length in words and sites.
- `get_project { id_or_name, offset?, max_chars? }`: a project's brief (Brief.md), its chats and its notes. Long briefs come in slices with `next_offset`, as in `get_chat`.
- `get_note { project, file, offset?, max_chars? }`: one note from a project's `notes/` folder, as plain text. Only `.md` and `.txt` notes that index.json lists for that project, each at most 5 MB.
- `search_chats` and `list_chats` take a `project` filter (a project id or its name).

It reads the project folders Threadkeep 3.0 writes and still reads folders from Threadkeep 2.x. A 2.x folder has no projects: `list_projects` answers with an empty list and says to update Threadkeep to 3.0. The other tools work on it as before.

Unchanged: it stays read-only and serves only the files index.json lists (chats, and now each project's Brief.md and listed notes). It talks only over stdio, never opens a port and makes no network call.

## 0.1.0

First release: `search_chats`, `get_chat` and `list_chats`, read-only, over one Threadkeep memory folder.
