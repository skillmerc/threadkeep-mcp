import { test } from "node:test";
import assert from "node:assert/strict";
import { openLibrary, LibraryError } from "../src/library.js";
import { makeLibrary } from "./helpers.mjs";

test("opens the fixture: 6 chats over 4 sites served, every bad entry refused", async (t) => {
  const lib = makeLibrary();
  t.after(lib.cleanup);
  const warnings = [];
  const out = await openLibrary(lib.root, { warn: (m) => warnings.push(m) });
  const ids = out.chats.map((c) => c.id).sort();
  assert.deepEqual(ids, ["chatgpt:6740c1f2-0001", "chatgpt:6740c1f2-0002", "claude:8f1e0c55-0003",
    "claude:8f1e0c55-0004", "deepseek:a1b2c3d4-0006", "gemini:c0ffee00-0005"]);
  assert.equal(new Set(out.chats.map((c) => c.site)).size, 4);
  const refused = Object.fromEntries(out.refused.map((r) => [r.file, r.reason]));
  assert.equal(out.refused.length, 10);
  assert.equal(refused["../outside.md"], "bad path segment");
  assert.equal(refused["chatgpt/../../outside.md"], "bad path segment");
  assert.equal(refused["../memory-old/a.md"], "bad path segment");
  assert.equal(refused["/etc/hosts.md"], "absolute path");
  assert.equal(refused["C:\\x.md"], "backslash in path");
  assert.equal(refused["gemini/notes.txt"], "not a .md file");
  assert.equal(refused["gemini/gone.md"], "file not found");
  assert.match(refused["claude/big.md"], /over 25 MB/);
  if (lib.symlinks) {
    assert.equal(refused["chatgpt/link to outside.md"], "outside the folder");
    assert.equal(refused["linked/escape.md"], "outside the folder");
  }
  assert.equal(warnings.length, 10);
  // The unmanaged and the unlisted file are on disk but never served.
  const files = out.chats.map((c) => c.file);
  assert.ok(!files.some((f) => f.includes("Old budget notes") || f.includes("my own notes")));
});

test("duplicate ids and entries without an id are refused", async (t) => {
  const lib = makeLibrary();
  t.after(lib.cleanup);
  const { writeIndex } = await import("./helpers.mjs");
  const f = "claude/2026-11-19 Refactor the sync planner c516a772.md";
  writeIndex(lib.root, { format: "threadkeep-memory", version: 1, chats: [{ id: "a", file: f }, { id: "a", file: f }, { file: f }, null] });
  const out = await openLibrary(lib.root);
  assert.equal(out.chats.length, 1);
  assert.equal(out.refused.length, 3);
});

test("a missing folder is a LibraryError", async () => {
  await assert.rejects(openLibrary("/definitely/not/here/tk"), LibraryError);
});
