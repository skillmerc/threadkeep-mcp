import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { parseFrontMatter } from "../src/frontmatter.js";
import { queryTokens } from "../src/tokenize.js";
import { MemoryStore, snippets } from "../src/store.js";
import { readInside, PathRefused } from "../src/paths.js";
import { IDS, makeLibrary, readIndex, saveIndex, writeChat } from "./helpers.mjs";

test("front matter: every value read with JSON.parse, hostile titles kept exactly", () => {
  const { fields, body } = parseFrontMatter('---\nid: "a:1"\ntitle: "Kitchen shelf: yes or null?\\n---"\nmessages: 3\ntags: ["x", "数据库"]\npinned: false\nbad: yes\n---\n# Body\n');
  assert.equal(fields.id, "a:1");
  assert.equal(fields.title, "Kitchen shelf: yes or null?\n---");
  assert.equal(fields.messages, 3);
  assert.equal(fields.tags[1], "数据库");
  assert.equal(fields.pinned, false);
  assert.equal("bad" in fields, false, "non-JSON value skipped");
  assert.equal(body, "# Body\n");
  assert.equal(parseFrontMatter("# no fm\n").body, "# no fm\n");
  assert.equal(parseFrontMatter("---\nid: \"x\"\nno closing fence\n").body, "---\nid: \"x\"\nno closing fence\n");
  assert.equal(parseFrontMatter('---\r\nid: "crlf"\r\n---\r\nbody').fields.id, "crlf");
});

test("query tokens match the library page: words, CJK bigrams, accents folded", () => {
  assert.deepEqual(queryTokens("Café PRICING a"), ["cafe", "pricing"]);
  assert.deepEqual(queryTokens("数据库"), ["数据", "据库"]);
  assert.deepEqual(queryTokens("索"), ["索"]);
});

test("snippets: at most 3, about 300 characters, around the words, cut marks", () => {
  const filler = "lorem ipsum dolor sit amet ".repeat(40);
  const body = `${filler} the oak shelf ${filler} more oak here ${filler} oak again ${filler} oak last ${filler}`;
  const s = snippets(body, ["oak"], { max: 3, chars: 300 });
  assert.equal(s.length, 3);
  for (const x of s) {
    assert.ok(x.length <= 310, `snippet length ${x.length}`);
    assert.match(x, /oak/);
    assert.match(x, /^\.\.\./);
  }
  assert.deepEqual(snippets("nothing here", ["oak"]), []);
  const cjk = snippets("前文。按用户和更新时间建立复合索引。后文", ["索引"]);
  assert.equal(cjk.length, 1);
  assert.match(cjk[0], /复合索引/);
});

test("store: index built from the listed files only, ranking, filters, reload reuses unchanged chats", async (t) => {
  const lib = makeLibrary();
  t.after(lib.cleanup);
  const warns = [];
  const store = await new MemoryStore(lib.root, { warn: (m) => warns.push(m) }).open();
  assert.equal(store.size, 6);
  assert.equal(store.search("UNMANAGED_MARKER").matches.length, 0);
  assert.equal(store.search("UNLISTED_MARKER").matches.length, 0);
  assert.equal(store.search("OUTSIDE_MARKER").matches.length, 0);
  assert.equal(store.search("SIBLING_MARKER").matches.length, 0);
  assert.deepEqual(store.search("索引").matches.map((m) => m.doc.id), [IDS.chinese]);
  assert.deepEqual(store.search("code", {}).matches.length, 0, "tags are filters, not body text");
  assert.deepEqual(store.filtered({ tag: "code" }).map((d) => d.id).sort(), [IDS.refactor, IDS.chinese].sort());
  assert.deepEqual(store.filtered({ folder: "clients" }).map((d) => d.id), [IDS.pricing]);
  assert.deepEqual(store.filtered({ folder: "" }).map((d) => d.id).sort(), [IDS.kitchen, IDS.sourdough].sort());

  // Title hit above body hit even when the body hit is newer; equal scores: newest first.
  const index = readIndex(lib.root);
  index.chats.push(
    writeChat(lib.root, { id: "chatgpt:new-body", title: "Weekend plans", created: "2026-11-27T10:00:00Z", body: "We talked about sourdough starters and bread." }),
    writeChat(lib.root, { id: "chatgpt:twin-old", title: "Twin note", created: "2026-11-01T10:00:00Z", body: "zebra crossing" }),
    writeChat(lib.root, { id: "chatgpt:twin-new", title: "Twin note", created: "2026-11-02T10:00:00Z", body: "zebra crossing" }),
  );
  const gen = store.generation;
  saveIndex(lib.root, index);
  await store.fresh();
  assert.equal(store.generation, gen + 1);
  assert.equal(store.size, 9);
  assert.match(warns.at(-1), /now 9 chats \(3 read, 6 unchanged, 0 skipped\)/);
  const sd = store.search("sourdough").matches;
  assert.deepEqual(sd.map((m) => m.doc.id), [IDS.sourdough, "chatgpt:new-body"]);
  assert.ok(sd[0].titleHits > 0 && sd[1].titleHits === 0);
  assert.deepEqual(store.search("zebra crossing").matches.map((m) => m.doc.id), ["chatgpt:twin-new", "chatgpt:twin-old"]);

  // Unchanged index: no rebuild.
  await store.fresh();
  assert.equal(store.generation, gen + 1);

  // Broken index.json mid-write: keep serving the old chats, retry next call.
  const p = path.join(lib.root, ".threadkeep", "index.json");
  const good = fs.readFileSync(p, "utf8");
  fs.writeFileSync(p, good.slice(0, 100));
  fs.utimesSync(p, new Date(Date.now() + 60000), new Date(Date.now() + 60000));
  await store.fresh();
  assert.equal(store.size, 9);
  assert.match(warns.at(-1), /cannot be read, still serving the previous 9 chats/);
  saveIndex(lib.root, JSON.parse(good));
  await store.fresh();
  assert.equal(store.size, 9);
  assert.equal(store.generation, gen + 2);
});

test("readInside re-checks the path at read time and refuses a swapped-in symlink", { skip: process.platform === "win32" }, async (t) => {
  const lib = makeLibrary();
  t.after(lib.cleanup);
  const root = fs.realpathSync.native(lib.root);
  const file = "gemini/2026-11-15 Sourdough schedule b5aeac5e.md";
  assert.match((await readInside(root, file)).text, /sourdough/i);
  fs.rmSync(path.join(root, file));
  fs.symlinkSync(path.join(lib.parent, "outside.md"), path.join(root, file));
  await assert.rejects(readInside(root, file), (e) => e instanceof PathRefused && e.reason === "outside the folder");
});
