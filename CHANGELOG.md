# Changelog

All notable changes to threadkeep-mcp. Made by SKILLMERC.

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
