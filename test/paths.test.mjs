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

test("Windows names that alias or escape are refused on every OS (task 2020)", () => {
  const cases = {
    "D:/x.md": "drive letter path", "d:x.md": "drive letter path", "Z:\\memory\\x.md": "backslash in path",
    "//server/share/x.md": "absolute path", "\\\\server\\share\\x.md": "backslash in path",
    "//?/C:/x.md": "absolute path", "\\\\?\\C:\\x.md": "backslash in path", "//./NUL": "absolute path",
    "claude/a.md:hidden.md": "colon in path (drive or data stream)", "claude/a.md::$DATA": "colon in path (drive or data stream)",
    "claude:hidden.md": "colon in path (drive or data stream)",
    "claude./a.md": "trailing dot or space in path", "claude /a.md": "trailing dot or space in path",
    "claude/a.md.": "trailing dot or space in path", "claude/a.md ": "trailing dot or space in path",
    "claude/a.md...": "trailing dot or space in path", ".../a.md": "trailing dot or space in path", "claude/.. /a.md": "trailing dot or space in path",
    "MEMORY~1/a.md": "8.3 short name in path", "claude/REFACT~1.MD": "8.3 short name in path", "claude/2026-1~1.md": "8.3 short name in path",
    "claude/NUL.md": "Windows device name in path", "con/a.md": "Windows device name in path", "claude/COM1.md": "Windows device name in path",
    "claude/lpt9.md": "Windows device name in path", "claude/aux .md": "Windows device name in path", "claude/CONIN$.md": "Windows device name in path",
    "claude/a<b.md": "character not allowed in a Windows name", "claude/a?.md": "character not allowed in a Windows name",
    "claude/*.md": "character not allowed in a Windows name", "claude/a\u0007.md": "character not allowed in a Windows name",
  };
  for (const [f, reason] of Object.entries(cases)) {
    assert.throws(() => checkRelativeShape(f), (e) => e instanceof PathRefused && e.reason === reason, f);
  }
  // Real chat names in the spec format still pass, including a tilde that is not an 8.3 name.
  for (const f of ["claude/2026-11-19 Refactor the sync planner c516a772.md", "chatgpt/2026-11-21 v~1 plan 1a2b3c4d.md",
    "notebook/2026-11-21 Console notes 1a2b3c4d.md", "deepseek/2026-11-18 数据库索引设计 887af9b4.md", "gemini/my own notes.md"]) {
    assert.ok(checkRelativeShape(f), f);
  }
});

test("Windows hostile names are refused before the disk, even where Windows would open the real file", async (t) => {
  const lib = makeLibrary();
  t.after(lib.cleanup);
  const root = fs.realpathSync.native(lib.root);
  const name = "2026-11-19 Refactor the sync planner c516a772.md";
  if (process.platform === "win32") {
    // An alternate data stream on the real file, and what Windows maps the aliases to, are really there.
    fs.writeFileSync(path.join(root, "claude", name) + ":hidden.md", "ADS_MARKER\n");
  }
  for (const f of [`claude/${name}:hidden.md`, `claude./${name}`, `claude /${name}`, `claude/${name}.`, `claude/${name} `,
    "CLAUDE~1/" + name, "claude/2026-1~1.MD", "claude/NUL.md", "//?/" + root.replace(/\\/g, "/") + "/claude/" + name]) {
    await assert.rejects(resolveInside(root, f), (e) => e instanceof PathRefused && e.reason !== "file not found", f);
  }
  assert.ok((await resolveInside(root, `claude/${name}`)).size > 0);
});

test("isInside on Windows: another drive and a UNC share are outside, drive letter case is the same folder", { skip: process.platform !== "win32" }, () => {
  const root = "C:\\Users\\runneradmin\\memory";
  assert.equal(isInside(root, "C:\\Users\\runneradmin\\memory\\claude\\a.md"), true);
  assert.equal(isInside(root, "c:\\users\\RUNNERADMIN\\memory\\claude\\a.md"), true);
  assert.equal(isInside(root, "D:\\Users\\runneradmin\\memory\\claude\\a.md"), false);
  assert.equal(isInside(root, "\\\\server\\share\\memory\\claude\\a.md"), false);
  assert.equal(isInside(root, "\\\\?\\C:\\Users\\runneradmin\\memory\\claude\\a.md"), false);
  assert.equal(isInside(root, "C:\\Users\\runneradmin\\memory-old\\a.md"), false);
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
  const root = fs.realpathSync.native(lib.root); // same as the server (fs.promises.realpath); the JS realpathSync keeps 8.3 short names on Windows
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
