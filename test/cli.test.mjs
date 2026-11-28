import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { BIN, makeLibrary, writeIndex } from "./helpers.mjs";

function run(args) {
  const r = spawnSync(process.execPath, [BIN, ...args], { input: "", encoding: "utf8", timeout: 15000 });
  return { code: r.status, stdout: r.stdout, stderr: r.stderr };
}

// Every refusal: non-zero exit, a clear line on stderr, and NOTHING on stdout
// (an MCP client would try to parse stdout as JSON-RPC).
function refused(r, pattern) {
  assert.notEqual(r.code, 0, r.stderr);
  assert.equal(r.stdout, "", "stdout must stay empty");
  assert.match(r.stderr, pattern);
}

test("no --dir, empty --dir, --dir with no value, unknown argument", () => {
  refused(run([]), /missing --dir/);
  refused(run(["--dir", ""]), /--dir is empty/);
  refused(run(["--dir"]), /--dir needs a folder path/);
  refused(run(["--dir", "/tmp", "--write"]), /unknown argument: --write/);
});

test("--help and --version answer on stderr, exit 0, stdout empty", () => {
  for (const a of ["--help", "--version"]) {
    const r = run([a]);
    assert.equal(r.code, 0);
    assert.equal(r.stdout, "");
    assert.ok(r.stderr.length > 0);
  }
});

test("refuses a missing folder, a file, a folder with no index.json", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "tk-mcp-cli-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  refused(run(["--dir", path.join(tmp, "nope")]), /refusing to start: folder not found/);
  fs.writeFileSync(path.join(tmp, "file.md"), "x");
  refused(run(["--dir", path.join(tmp, "file.md")]), /refusing to start: not a folder/);
  refused(run(["--dir", tmp]), /refusing to start: no \.threadkeep\/index\.json/);
  refused(run(["--dir=" + tmp]), /refusing to start: no \.threadkeep\/index\.json/);
});

test("refuses an index.json that is broken, foreign, a future version, or a symlink out", (t) => {
  const lib = makeLibrary();
  t.after(lib.cleanup);
  writeIndex(lib.root, "{ not json");
  refused(run(["--dir", lib.root]), /refusing to start: .*not valid JSON/);
  writeIndex(lib.root, "[]");
  refused(run(["--dir", lib.root]), /not a JSON object/);
  writeIndex(lib.root, { format: "something-else", version: 1, chats: [] });
  refused(run(["--dir", lib.root]), /not a Threadkeep memory index/);
  writeIndex(lib.root, { format: "threadkeep-memory", version: 2, chats: [] });
  refused(run(["--dir", lib.root]), /version 2; this server reads version 1/);
  writeIndex(lib.root, { format: "threadkeep-memory", version: 1 });
  refused(run(["--dir", lib.root]), /no "chats" list/);
  if (lib.symlinks) {
    const idx = path.join(lib.root, ".threadkeep", "index.json");
    const outsideIdx = path.join(lib.parent, "outside-index.json");
    fs.writeFileSync(outsideIdx, JSON.stringify({ format: "threadkeep-memory", version: 1, chats: [] }));
    fs.rmSync(idx);
    fs.symlinkSync(outsideIdx, idx);
    refused(run(["--dir", lib.root]), /points outside the folder/);
  }
});
