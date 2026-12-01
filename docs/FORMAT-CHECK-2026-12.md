# Import format check, December 2026

The weekly import canary warned that two tools had moved past the versions the readers' fixtures were written for:

- Codex: 0.133.0 to 0.172.0
- opencode: 1.1.51 to 1.19.6

Claude Code moved only 2.1.332 to 2.1.333 and was not part of this check.

Both tools were checked from public source only (GitHub raw files at the release tags). Nothing was installed or run, and no account was used.

## Codex 0.133.0 to 0.172.0

Compare: https://github.com/openai/codex/compare/rust-v0.133.0...rust-v0.172.0 (7,163 commits).

### What stayed the same

- The line wrapper is still `{ timestamp, type, payload }` with `session_meta`, `turn_context`, `response_item`, `event_msg` and `compacted`.
  - 0.133.0: `RolloutLine` and `RolloutItem` in https://github.com/openai/codex/blob/rust-v0.133.0/codex-rs/protocol/src/protocol.rs
  - 0.172.0: `RolloutItemWire` in https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/history/src/rollout_payload.rs and `decode_rollout_line` in https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/rollout/src/lib.rs
- `response_item` messages keep `role` and `content` with `input_text`, `output_text` and `input_image` items. They are still written to the rollout in both history modes (`should_persist_response_item` in https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/rollout/src/policy.rs).
- `session_meta` still has `id`, `timestamp`, `cwd` and `cli_version` (`SessionMeta` in protocol.rs at both tags).
- Files are still `sessions/YYYY/MM/DD/rollout-*.jsonl` and `archived_sessions/`, optionally compressed as `.jsonl.zst` (https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/rollout/src/compression.rs).
- `session_index.jsonl` is still `{ id, thread_name, updated_at }` (https://github.com/openai/codex/blob/rust-v0.133.0/codex-rs/rollout/src/session_index.rs, https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/rollout/src/session_index.rs). 0.172.0 only adds a lock file next to it.
- `external_agent_session_imports.json` keeps the same name and `records[].imported_thread_id`. 0.172.0 adds optional `source_modified_at`, `connector_names`, `title` and a top-level `detected_connector_records` list (https://github.com/openai/codex/blob/rust-v0.133.0/codex-rs/external-agent-sessions/src/ledger.rs, https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/external-agent-migration/src/sessions/ledger.rs). Codex can now also copy in Cursor sessions; they are listed in the same file, so they are skipped the same way.

### What changed and matters to the reader

1. **Paginated history.** `SessionMeta` gains `history_mode` (`legacy` or `paginated`), `history_base` `{ thread_id, end_ordinal_exclusive, end_byte_offset }` and `subagent_history_start_ordinal`, and every line can carry an `ordinal` (`ThreadHistoryMode`, `HistoryPosition` in https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/protocol/src/protocol.rs). Codex migrates old rollouts into this mode in place (https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/thread-store/src/local/rollout_migration.rs, canonicalizer in `rollout_migration/canonicalizer.rs`); the migrated file keeps the `response_item` messages.
2. **Forks hold only their own turns.** A paginated fork writes a new rollout whose `history_base` points at the source rollout and a byte offset into it (https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/thread-store/src/local/paginated_fork.rs). Before, a fork copied the whole history into its own file. Read on its own, a new fork would lose every inherited turn.
3. **Revert writes a second rollout for the same thread.** "Old rollouts stay intact. The new file references the retained prefix" (https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/thread-store/src/local/revert_thread.rs). The new file is named `rollout-<time>-<thread id>_<rollout id>.jsonl` (https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/rollout/src/rollout_file_name.rs) and its `session_meta.id` is still the thread id. The old reader kept the first file it met for an id, so after a revert it imported the old rollout (with the turns the user took back) and dropped every turn after the revert.
4. **Subagent context.** A subagent rollout's records before `subagent_history_start_ordinal` are context copied from its parent ("Earlier rollout records are inherited model context", protocol.rs). Read as-is they repeat the parent's turns.
5. New record types that hold no user or assistant text: `world_state`, `inter_agent_communication`, `inter_agent_communication_metadata`, `token_usage_record`, `retained_context`, `security_risk_score`, `dynamic_tools_updated`, `realtime_item`, and the `agent_message` response item (agent to agent traffic). The reader already ignores anything that is not a `message`.
6. Message details: `input_image` may now carry `file_id` instead of `image_url`; `output_text` may carry `annotations` and `logprobs`; messages may carry `phase`, `status`, `id` and `encrypted_content` (https://github.com/openai/codex/blob/rust-v0.172.0/codex-rs/protocol/src/models.rs vs https://github.com/openai/codex/blob/rust-v0.133.0/codex-rs/protocol/src/models.rs). The reader matches on `type` only, so all of these read as before.

### What the Codex reader does now (`src/import/codex.js`)

- Reads `history_mode`, `history_base` and `subagent_history_start_ordinal` from the session's own `session_meta`, and the byte offset and `ordinal` of every message line.
- A rollout with a `history_base` gets the base rollout's messages that start before `end_byte_offset` put in front of its own (following a chain of bases, up to 32 deep). Offsets count decoded bytes, so `.zst` files work the same way.
- When several rollouts share a thread id, it imports one: the rollout no other rollout of that thread builds on, newest first. The older rollouts of a reverted thread are not imported on their own.
- A subagent rollout drops its records before `subagent_history_start_ordinal` and does not join a base.
- If a base file is gone, the session keeps its own turns and the scan adds a note ("N Codex sessions continue an earlier session whose file is gone ...", `skipped.missingBase`).
- A `history_mode` other than `legacy` or `paginated` makes that file unreadable, so a future layout stops the command with "format changed" instead of being guessed at.
- Old layouts (0.4x without the wrapper, and the 0.1xx legacy mode) read exactly as before.

Limits, unchanged by this release: a `thread_rolled_back` event inside one legacy file is not applied (it exists at both tags); a message whose text is only in `encrypted_content` has nothing readable to import.

## opencode 1.1.51 to 1.19.6

Repository: https://github.com/anomalyco/opencode (github.com/sst/opencode redirects there).

Note on the old tag: at v1.1.51 the public source still stores sessions as JSON files under `storage/` (https://github.com/anomalyco/opencode/blob/v1.1.51/packages/opencode/src/storage/storage.ts, `Storage.write(["session", ...])` in https://github.com/anomalyco/opencode/blob/v1.1.51/packages/opencode/src/session/index.ts). The SQLite database the reader opens came later (the database on this Mac was written by 1.2.6). The reader does not read the JSON layout; that was true before this check too.

### What stayed the same

- Database path: `~/.local/share/opencode/opencode.db` for the `latest`, `beta` and `prod` channels, which is what the npm package uses (`path()` in https://github.com/anomalyco/opencode/blob/v1.19.6/packages/core/src/database/database.ts). Other channels use `opencode-<channel>.db`, and `OPENCODE_DB` can point elsewhere.
- Every column the reader queries still exists: `project.id, worktree`; `session.id, project_id, parent_id, directory, title, version, time_created, time_updated`; `message.id, session_id, time_created, data`; `part.id, message_id, session_id, data` (https://github.com/anomalyco/opencode/blob/v1.19.6/packages/core/src/session/sql.ts, https://github.com/anomalyco/opencode/blob/v1.19.6/packages/core/src/project/sql.ts).
- `message.data` is still the message info without `id` and `sessionID`, and `part.data` the part without its ids (`messageData` and `partData` in https://github.com/anomalyco/opencode/blob/v1.19.6/packages/core/src/session/projector.ts).
- Part shapes: `text` still has `text`, `synthetic`, `ignored`, `time`, `metadata`; the assistant compaction summary is still `summary: true`; sub-sessions still have `parent_id` (https://github.com/anomalyco/opencode/blob/v1.19.6/packages/schema/src/v1/session.ts vs https://github.com/anomalyco/opencode/blob/v1.1.51/packages/opencode/src/session/message-v2.ts). The part union has the same twelve types.
- opencode's own command line still writes turns through `updateMessage` and `updatePart` into `message` and `part` (https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/processor.ts, https://github.com/anomalyco/opencode/blob/v1.19.6/packages/opencode/src/session/prompt.ts; neither uses the newer session events).

### What changed

- `session` gained `workspace_id`, `path`, `summary_*`, `metadata`, `cost`, `tokens_*`, `revert`, `permission`, `agent`, `model`, `time_compacting` (migrations under https://github.com/anomalyco/opencode/tree/v1.19.6/packages/core/src/database/migration, for example `20260428004200_add_session_path.ts`).
- `project` gained icon fields, `sandboxes` and `commands`; a new `project_directory` table lists a project's folders. Windows paths in `worktree` and `directory` were normalized to forward slashes (`20260601010001_normalize_storage_paths.ts`).
- `compaction` parts gained optional `overflow` and `tail_start_id`.
- New tables for a newer session engine: `session_message`, `session_input`, `session_context_epoch`, `event`. Their migrations wipe them more than once as "pre-launch" (`20260603040000_session_message_projection_order.ts`, `20260622170816_reset_v2_session_state.ts`), and the command line does not write to them yet.

None of this changes what the reader reads.

### What the opencode reader does now (`src/import/opencode.js`)

- Reads the same four tables and columns as before.
- New guard: if a `session_message` table exists, it counts its rows per `session_id` (no other column is read). A session with no rows in `message` or `part` but rows in `session_message` is reported unreadable (`skipped.newerOnly`) instead of being imported as an empty session. If opencode moves its turns to the newer table, the command stops with "format changed" rather than silently losing them.

## Tests

- `test/import-codex.test.mjs`: five new tests built to the 0.172.0 shape (a reverted thread, a fork with its inherited turns, a subagent with copied context, a missing base file, an unknown `history_mode`, a compressed reverted rollout). The 0.133.0 and 0.4x fixtures are unchanged.
- `test/import-opencode.test.mjs`: a database with the 1.19.6 tables and columns, new part fields and a session that only has `session_message` rows; the 1.1 layout still reads clean. The read-only test now allows the `session_message` count query and checks it reads nothing but `session_id`.
- `ci/import-canary.mjs`: the tested-against versions are now Codex 0.172.0 and opencode 1.19.6, and each still appears in its reader's test file.
- Real data on this Mac, counts only (old and new reader give the same numbers): Codex 55 files, 0 unreadable, 5 sessions, 69 messages, 50 copied-in sessions skipped; opencode 13 sessions, 0 unreadable, 1,478 messages, 11 sub-sessions skipped.
