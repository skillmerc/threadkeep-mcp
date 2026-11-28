import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { checkRelativeShape, isInside, resolveInside, PathRefused } from "../src/paths.js";
import { makeLibrary } from "./helpers.mjs";

test("shape check refuses escapes before touching the disk", () => {
  const bad = ["", "../outside.md", "a/../../b.md", "/etc/hosts.md", "C:\\x.md", "c:/x.md", "C:x.md",
    "\\\\server\\share\\x.md", "a\\..\\b.md", "./a.md", "a//b.md", "a/./b.md", "a/", "a\0b.md", "x".repeat(1025)];
  for (const f of bad) assert.throws(() => checkRelativeShape(f), PathRefused, f);
  for (const f of [null, undefined, 5, {}, []]) assert.throws(() => checkRelativeShape(f), PathRefused);
  assert.deepEqual(checkRelativeShape("chatgpt/2026-11-21 a b.md"), ["chatgpt", "2026-11-21 a b.md"]);
  assert.deepEqual(checkRelativeShape("..notes.md"), ["..notes.md"]);
});

test("isInside uses path.relative, so a sibling with the same prefix is outside", () => {
  const root = path.resolve("/tmp/x/memory");
  assert.equal(isInside(root, path.join(root, "a.md")), true);
  assert.equal(isInside(root, path.join(root, "..notes.md")), true);
  assert.equal(isInside(root, path.resolve("/tmp/x/memory-old/a.md")), false);
  assert.equal(isInside(root, path.resolve("/tmp/x/outside.md")), false);
  assert.equal(isInside(root, root), false);
});

test("resolveInside follows symlinks and refuses what lands outside", async (t) => {
  const lib = makeLibrary();
  t.after(lib.cleanup);
  const root = fs.realpathSync(lib.root);
  const ok = await resolveInside(root, "claude/2026-11-19 Refactor the sync planner c516a772.md");
  assert.ok(ok.size > 0);
  const reasons = {};
  for (const f of ["chatgpt/link to outside.md", "linked/escape.md", "claude/big.md", "gemini/notes.txt", "gemini/gone.md"]) {
    await assert.rejects(resolveInside(root, f), (e) => { reasons[f] = e.reason; return e instanceof PathRefused; }, f);
  }
  if (lib.symlinks) {
    assert.equal(reasons["chatgpt/link to outside.md"], "outside the folder");
    assert.equal(reasons["linked/escape.md"], "outside the folder");
  }
  assert.match(reasons["claude/big.md"], /over 25 MB/);
  assert.equal(reasons["gemini/notes.txt"], "not a .md file");
  assert.equal(reasons["gemini/gone.md"], "file not found");
  // A symlink inside the folder that stays inside is fine.
  if (lib.symlinks) {
    fs.symlinkSync("2026-11-19 Refactor the sync planner c516a772.md", path.join(root, "claude", "inside link.md"));
    assert.ok((await resolveInside(root, "claude/inside link.md")).size > 0);
  }
  // A folder is not a file.
  fs.mkdirSync(path.join(root, "claude", "dir.md"));
  await assert.rejects(resolveInside(root, "claude/dir.md"), (e) => e.reason === "not a regular file");
});
