// Import file format "threadkeep-import 1": front matter bytes and key order,
// boundary lines, round trip, file names.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildImportFile,
  parseImportFile,
  importFileName,
  pickBoundary,
  joinMessages,
  KEYS,
  ImportFileError,
} from "../src/import/file.js";

const base = () => ({
  id: "claude-code:0b6f1c2e-1111-2222-3333-444455556666",
  site: "claude-code",
  siteName: "Claude Code",
  title: "Fix the pricing page",
  project: "Pricing page redesign",
  folder: "Claude Code",
  repo: "pricing-site",
  repoId: "a1b2c3d4e5f6",
  created: "2026-11-30T08:08:00.123Z",
  updated: "2026-11-30T09:10:11.999Z",
  toolVersion: "2.1.332",
  redacted: 2,
  messages: [
    { role: "user", text: "Why does the table break?\n\n## You\nThis heading is part of my message." },
    { role: "assistant", text: "Look at this:\n\n```js\nconst a = 1;\n```" },
    { role: "assistant", text: "Second part of the same answer.", tools: ["Edit", "Bash", "Edit"] },
    { role: "user", text: "Thanks" },
  ],
});

test("front matter: exact bytes and key order", () => {
  const f = buildImportFile(base(), { random: () => "1a2b3c4d" });
  const expected = [
    "---",
    "threadkeep_import: 1",
    'id: "claude-code:0b6f1c2e-1111-2222-3333-444455556666"',
    'site: "claude-code"',
    'site_name: "Claude Code"',
    'title: "Fix the pricing page"',
    'project: "Pricing page redesign"',
    'folder: "Claude Code"',
    'repo: "pricing-site"',
    'repo_id: "a1b2c3d4e5f6"',
    'created: "2026-11-30T08:08:00Z"',
    'updated: "2026-11-30T09:10:11Z"',
    "messages: 3",
    "redacted: 2",
    'tool_version: "2.1.332"',
    'boundary: "tk-1a2b3c4d"',
    "---",
    "<!-- tk-1a2b3c4d user -->",
    "Why does the table break?",
    "",
    "## You",
    "This heading is part of my message.",
    "<!-- tk-1a2b3c4d assistant -->",
    "Look at this:",
    "",
    "```js",
    "const a = 1;",
    "```",
    "",
    "Second part of the same answer.",
    "<!-- tk-1a2b3c4d user -->",
    "Thanks",
    "",
  ].join("\n");
  assert.equal(f.text, expected);
  assert.equal(f.name, importFileName(base().id));
  const keys = f.text.split("\n---\n")[0].split("\n").slice(1).map((l) => l.split(":")[0]);
  assert.deepEqual(keys, KEYS);
});

test("round trip: parse gives back the joined messages and every field", () => {
  const f = buildImportFile(base());
  const p = parseImportFile(f.text);
  assert.deepEqual(p.messages, f.messages);
  assert.equal(p.meta.title, "Fix the pricing page");
  assert.equal(p.meta.messages, 3);
  assert.equal(p.meta.redacted, 2);
  assert.equal(p.meta.boundary, f.boundary);
  assert.equal(p.messages[0].text.includes("## You"), true, "a heading inside a message never splits it");
});

test("round trip keeps odd text: markers of another boundary, CRLF, blank lines, unicode", () => {
  const s = base();
  s.messages = [
    { role: "user", text: "line one\r\n\r\n\r\nline four\r\n<!-- tk-00000000 assistant -->\r\n---\r\n" },
    { role: "assistant", text: "   indented first line\n\ttab\n\u2028 sep \u00e9\ud83d\ude00" },
  ];
  const f = buildImportFile(s);
  const p = parseImportFile(f.text);
  assert.deepEqual(p.messages, [
    { role: "user", text: "line one\n\n\nline four\n<!-- tk-00000000 assistant -->\n---" },
    { role: "assistant", text: "   indented first line\n\ttab\n\u2028 sep \u00e9\ud83d\ude00" },
  ]);
  assert.ok(f.text.endsWith("\n") && !f.text.endsWith("\n\n"), "one final newline");
  assert.ok(!f.text.includes("\r"));
});

test("boundary never occurs in the kept text: a clash is retried", () => {
  const s = base();
  s.messages = [{ role: "user", text: "quoted: <!-- tk-aaaaaaaa user -->" }];
  const seq = ["aaaaaaaa", "bbbbbbbb"];
  const f = buildImportFile(s, { random: () => seq.shift() });
  assert.equal(f.boundary, "tk-bbbbbbbb");
  assert.deepEqual(parseImportFile(f.text).messages, [{ role: "user", text: "quoted: <!-- tk-aaaaaaaa user -->" }]);
  for (let i = 0; i < 50; i++) {
    const b = buildImportFile(base()).boundary;
    assert.match(b, /^tk-[0-9a-f]{8}$/);
  }
  assert.equal(pickBoundary(["<!-- tk-11111111"], (() => { const q = ["11111111", "22222222"]; return () => q.shift(); })()), "tk-22222222");
});

test("same-role join and tool notes (off by default, names only when on)", () => {
  const off = buildImportFile(base());
  assert.ok(!off.text.includes("Used tools"));
  const on = buildImportFile(base(), { toolNotes: true });
  assert.ok(on.text.includes("Second part of the same answer.\n\n*Used tools: Edit, Bash (3 calls)*\n"));
  assert.deepEqual(joinMessages([{ role: "user", text: "a" }, { role: "user", text: "b" }, { role: "system", text: "x" }, { role: "assistant", text: "  " }]), [
    { role: "user", text: "a\n\nb" },
  ]);
});

test("same id gives the same file name; title and values stay on one line", () => {
  assert.equal(importFileName("codex:abc"), importFileName("codex:abc"));
  assert.notEqual(importFileName("codex:abc"), importFileName("codex:abd"));
  assert.match(importFileName("codex:abc"), /^codex-[0-9a-f]{12}\.md$/);
  const s = base();
  s.title = "two\nlines \"quoted\"";
  const f = buildImportFile(s);
  assert.ok(f.text.includes('title: "two lines \\"quoted\\""\n'));
  assert.equal(parseImportFile(f.text).meta.title, 'two lines "quoted"');
});

test("refuses files that are not import files, newer versions and broken ones", () => {
  const kind = (text) => {
    try {
      parseImportFile(text);
      return "ok";
    } catch (e) {
      assert.ok(e instanceof ImportFileError);
      return e.kind;
    }
  };
  const good = buildImportFile(base()).text;
  assert.equal(kind(good), "ok");
  assert.equal(kind("# Just a note\n"), "not-import");
  assert.equal(kind('---\ntitle: "x"\n---\nbody\n'), "not-import");
  assert.equal(kind(good.replace("threadkeep_import: 1", "threadkeep_import: 2")), "newer");
  assert.equal(kind(good.replace(/boundary: "tk-[0-9a-f]{8}"/, 'boundary: "x"')), "broken");
  assert.equal(kind(good.replace("messages: 3", "messages: 4")), "broken");
  assert.equal(kind(good.replace(/\n---\n/, "\n---\nstray text\n")), "broken");
  assert.throws(() => buildImportFile({ ...base(), id: "codex:1" }), ImportFileError);
});
