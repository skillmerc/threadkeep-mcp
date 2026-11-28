// Rebuilds the chat files and .threadkeep/index.json of test/fixtures/memory
// in the MEMORY-SPEC section 2 format. Run: node test/fixtures/make-fixture.mjs
// README.md, index.md, the unmanaged file and the unlisted file are kept by hand.
// The symlink, the oversize file and the sibling "memory-old" folder are made
// at test time (test/helpers.mjs), so the fixture checks out on every OS.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "memory");
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");
const q = (s) => JSON.stringify(s);

const chats = [
  ["chatgpt", "ChatGPT", "Pricing a SaaS for agencies", "chatgpt:6740c1f2-0001", "2026-11-21T08:14:03Z", "2026-11-23T10:02:11Z", "Clients/Acme", ["pricing", "acme"],
    [["You", "How should I price a SaaS for agencies with 5 to 50 seats?"], ["ChatGPT", "Start with three tiers and a per-seat add-on. Agencies buy on predictability."]]],
  ["chatgpt", "ChatGPT", "Kitchen shelf: yes or null?\n---", "chatgpt:6740c1f2-0002", "2026-11-22T09:00:00Z", "2026-11-22T09:30:00Z", "", [],
    [["You", "Which wood holds 20 kg over 80 cm?"], ["ChatGPT", "Oak or birch ply at 18 mm, with a bracket every 40 cm."]]],
  ["claude", "Claude", "Refactor the sync planner", "claude:8f1e0c55-0003", "2026-11-19T14:00:00Z", "2026-11-24T16:45:00Z", "Work", ["code"],
    [["You", "Split plan and apply in the sync module."], ["Claude", "Make plan() pure: it takes the index and the rendered chats and returns a list of writes."]]],
  ["claude", "Claude", "Trip to Chiang Mai", "claude:8f1e0c55-0004", "2026-11-10T07:00:00Z", "2026-11-12T07:20:00Z", "Personal/Travel", ["travel"],
    [["You", "Three days in Chiang Mai in January, what should I see?"], ["Claude", "Doi Suthep at sunrise, the Sunday walking street and a cooking class."]]],
  ["gemini", "Gemini", "Sourdough schedule", "gemini:c0ffee00-0005", "2026-11-15T18:00:00Z", "2026-11-15T18:40:00Z", "", ["food"],
    [["You", "A sourdough schedule that fits a 9 to 5 job."], ["Gemini", "Mix at 21:00, shape at 07:00, cold proof all day, bake at 18:00."]]],
  ["deepseek", "DeepSeek", "数据库索引设计", "deepseek:a1b2c3d4-0006", "2026-11-18T03:00:00Z", "2026-11-18T03:30:00Z", "Work", ["数据库", "code"],
    [["You", "如何为聊天记录表设计索引？"], ["DeepSeek", "按用户和更新时间建立复合索引，全文搜索使用单独的倒排索引。"]]],
];

const entries = [];
for (const [site, siteName, title, id, created, updated, folder, tags, msgs] of chats) {
  const h8 = sha(id).slice(0, 8);
  const stem = title.replace(/[\\/:*?"<>|\n]+/g, " ").replace(/-{3,}/g, "").replace(/\s+/g, " ").trim();
  const file = `${site}/${created.slice(0, 10)} ${stem} ${h8}.md`;
  const fm = [
    "---", "threadkeep: 1", `id: ${q(id)}`, `site: ${q(site)}`, `site_name: ${q(siteName)}`, `title: ${q(title)}`,
    `url: ${q(`https://example.invalid/${site}/${id.split(":")[1]}`)}`, `created: ${q(created)}`, `updated: ${q(updated)}`,
    `messages: ${msgs.length}`, `folder: ${q(folder)}`, `tags: ${JSON.stringify(tags)}`, "pinned: false", "---",
  ];
  const body = [`# ${title.split("\n")[0]}`, "", `Exported ${updated}`, ""];
  for (const [who, text] of msgs) body.push(`## ${who}`, "", text, "");
  const bytes = Buffer.from(fm.join("\n") + "\n" + body.join("\n"), "utf8");
  fs.writeFileSync(path.join(root, file), bytes);
  entries.push({ id, file, site, title, updated, messages: msgs.length, folder, tags, sha256: sha(bytes), bytes: bytes.length });
}

// Entries the server must refuse. Some point at files test/helpers.mjs creates
// (symlink, oversize, sibling folder, outside file); unchanged they are missing.
const refuse = (id, file) => entries.push({ id, file, site: "chatgpt", title: id, updated: "2026-11-01T00:00:00Z", messages: 1, folder: "", tags: [], sha256: "0".repeat(64), bytes: 1 });
refuse("bad:parent", "../outside.md");
refuse("bad:absolute", "/etc/hosts.md");
refuse("bad:drive", "C:\\x.md");
refuse("bad:sibling", "../memory-old/a.md");
refuse("bad:symlink", "chatgpt/link to outside.md");
refuse("bad:symlink-dir", "linked/escape.md");
refuse("bad:oversize", "claude/big.md");
refuse("bad:not-md", "gemini/notes.txt");
refuse("bad:missing", "gemini/gone.md");
refuse("bad:dotdot-mid", "chatgpt/../../outside.md");

const files = ["README.md", "index.md"].map((f) => ({ file: f, sha256: sha(fs.readFileSync(path.join(root, f))) }));
const index = { format: "threadkeep-memory", version: 1, writtenAt: "2026-11-28T12:00:00Z", app: "Threadkeep 2.1.0", chats: entries, files };
fs.mkdirSync(path.join(root, ".threadkeep"), { recursive: true });
fs.writeFileSync(path.join(root, ".threadkeep", "index.json"), JSON.stringify(index, null, 2) + "\n");
fs.writeFileSync(path.join(root, "gemini", "notes.txt"), "not markdown\n");
console.log(`wrote ${chats.length} chats and ${entries.length} index entries`);
