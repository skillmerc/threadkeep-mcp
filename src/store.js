import fs from "node:fs/promises";
import path from "node:path";
import { openLibrary, LibraryError } from "./library.js";
import { readInside, PathRefused } from "./paths.js";
import { parseFrontMatter } from "./frontmatter.js";
import { tokenize, tokenSpans, queryTokens } from "./tokenize.js";

// The in-memory search index over a memory folder (MEMORY-SPEC 1.3).
// Built at start from the files listed in .threadkeep/index.json. Before each
// tool call fresh() stats index.json; when its mtime, size or inode changed the
// index is rebuilt. Chats whose file, sha256, size and mtime are unchanged keep
// their tokens, so a sync that changed one chat re-reads one file.
// If the new index.json is broken (for example caught half-written), the old
// index keeps serving and the next call tries again.

export const TITLE_WEIGHT = 3;
export const MAX_TOKENS_PER_CHAT = 20000;
const K1 = 1.2, B = 0.75;
const MAX_FOLDER_CHARS = 1000, MAX_TAGS = 50, MAX_TAG_CHARS = 200;

const str = (v, d = "") => (typeof v === "string" ? v : d);
const time = (v) => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  return Number.isFinite(t) ? t : 0;
};

function chatTf(title, body) {
  const tf = new Map();
  const titleTokens = new Set();
  let length = 0;
  for (const t of tokenize(title)) { tf.set(t, (tf.get(t) || 0) + TITLE_WEIGHT); titleTokens.add(t); length++; }
  for (const t of tokenize(body)) { tf.set(t, (tf.get(t) || 0) + 1); length++; }
  if (tf.size > MAX_TOKENS_PER_CHAT) {
    // Very large chats (code dumps): keep the most frequent tokens, plus every title token.
    const keep = [...tf].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, MAX_TOKENS_PER_CHAT);
    const kept = new Map(keep);
    for (const t of titleTokens) kept.set(t, tf.get(t));
    return { tf: kept, titleTokens, length };
  }
  return { tf, titleTokens, length };
}

// One chat as the tools show it: front matter first, index entry as fallback.
function describe(entry, fields) {
  const tags = Array.isArray(fields.tags) ? fields.tags : Array.isArray(entry.tags) ? entry.tags : [];
  return {
    id: entry.id,
    title: str(fields.title, str(entry.title, "(untitled)")),
    site: str(entry.site, str(fields.site)),
    site_name: str(fields.site_name),
    url: str(fields.url),
    created: str(fields.created),
    updated: str(fields.updated, str(entry.updated)),
    messages: Number.isFinite(fields.messages) ? fields.messages : Number.isFinite(entry.messages) ? entry.messages : null,
    folder: str(fields.folder, str(entry.folder)).slice(0, MAX_FOLDER_CHARS),
    tags: tags.filter((t) => typeof t === "string").slice(0, MAX_TAGS).map((t) => t.slice(0, MAX_TAG_CHARS)),
    pinned: fields.pinned === true,
    file: entry.file,
  };
}

export class MemoryStore {
  constructor(dir, { warn = () => {} } = {}) {
    this.dir = dir;
    this.warn = warn;
    this.root = null;
    this.docs = new Map(); // id -> doc
    this.postings = new Map(); // token -> Map(id -> tf)
    this.avgLength = 1;
    this.stamp = null;
    this.loading = null;
    this.generation = 0;
    this.refusedCount = 0;
  }

  get size() {
    return this.docs.size;
  }

  // First load. Throws LibraryError when the folder is not a memory folder.
  async open() {
    await this.load(true);
    return this;
  }

  async indexStamp(root = this.root) {
    const p = path.join(root, ".threadkeep", "index.json");
    try {
      const st = await fs.stat(p);
      return `${st.mtimeMs}:${st.size}:${st.ino}`;
    } catch (e) {
      return `missing:${e && e.code}`;
    }
  }

  // Called before every tool call.
  async fresh() {
    if (this.loading) return this.loading;
    const stamp = await this.indexStamp();
    if (stamp === this.stamp) return;
    this.loading = this.load(false).finally(() => { this.loading = null; });
    return this.loading;
  }

  async load(first) {
    // Stamp taken before reading, so a change made during the load is seen next call.
    const base = this.root ?? (await fs.realpath(path.resolve(this.dir)).catch(() => null));
    const stampBefore = base ? await this.indexStamp(base) : null;
    let lib;
    try {
      lib = await openLibrary(this.dir, { warn: this.warn });
    } catch (e) {
      if (first || !(e instanceof LibraryError)) throw e;
      this.warn(`index.json changed but cannot be read, still serving the previous ${this.docs.size} chats: ${e.message}`);
      return; // stamp not updated: the next call tries again
    }
    this.root = lib.root;
    const stamp = stampBefore ?? (await this.indexStamp());
    const docs = new Map();
    let reused = 0, read = 0, skipped = 0;
    for (const entry of lib.chats) {
      const prev = this.docs.get(entry.id);
      if (prev && prev.file === entry.file && prev.sha256 === entry.sha256 && prev.size === entry.size && prev.mtimeMs === entry.mtimeMs) {
        docs.set(entry.id, prev);
        reused++;
        continue;
      }
      let got;
      try {
        got = await readInside(lib.root, entry.file);
      } catch (e) {
        if (!(e instanceof PathRefused)) throw e;
        this.warn(`skipped ${JSON.stringify(entry.file)}: ${e.reason}`);
        skipped++;
        continue;
      }
      const { fields, body } = parseFrontMatter(got.text);
      const meta = describe(entry, fields);
      const { tf, titleTokens, length } = chatTf(meta.title, body);
      docs.set(entry.id, {
        ...meta,
        sha256: entry.sha256,
        size: got.size,
        mtimeMs: got.mtimeMs,
        time: time(meta.updated),
        tf, titleTokens, length,
      });
      read++;
    }
    const postings = new Map();
    let total = 0;
    for (const d of docs.values()) {
      total += d.length;
      for (const [t, n] of d.tf) {
        let m = postings.get(t);
        if (!m) postings.set(t, (m = new Map()));
        m.set(d.id, n);
      }
    }
    this.docs = docs;
    this.postings = postings;
    this.avgLength = docs.size ? Math.max(1, total / docs.size) : 1;
    this.stamp = stamp;
    this.refusedCount = lib.refused.length;
    this.generation++;
    if (!first) this.warn(`index.json changed: now ${docs.size} chats (${read} read, ${reused} unchanged, ${skipped} skipped)`);
    else if (skipped) this.warn(`${skipped} listed files could not be read and are not served`);
  }

  // Chats that pass the filters, as docs.
  filtered({ site, tag, folder, since, until } = {}) {
    const s = site ? site.toLowerCase() : null;
    const tg = tag ? tag.toLowerCase() : null;
    const f = typeof folder === "string" ? folder.toLowerCase().replace(/\/+$/, "") : null;
    const out = [];
    for (const d of this.docs.values()) {
      if (s && d.site.toLowerCase() !== s) continue;
      if (tg && !d.tags.some((x) => x.toLowerCase() === tg)) continue;
      if (f !== null) {
        const df = d.folder.toLowerCase();
        if (f === "" ? df !== "" : !(df === f || df.startsWith(f + "/"))) continue;
      }
      if (since != null && d.time < since) continue;
      if (until != null && d.time > until) continue;
      out.push(d);
    }
    return out;
  }

  // Every query token must match (AND). Order: chats with more query words in
  // the title first, then BM25 score (title words count 3 times), then the most
  // recently updated, then id.
  search(query, filters = {}) {
    const tokens = queryTokens(query);
    if (!tokens.length) return { tokens, matches: [] };
    const allowed = new Set(this.filtered(filters).map((d) => d.id));
    const lists = tokens.map((t) => this.postings.get(t) || new Map()).sort((a, b) => a.size - b.size);
    const n = this.docs.size;
    const matches = [];
    for (const id of lists[0].keys()) {
      if (!allowed.has(id)) continue;
      if (!lists.every((m) => m.has(id))) continue;
      const d = this.docs.get(id);
      let score = 0, titleHits = 0;
      for (const t of tokens) {
        const post = this.postings.get(t);
        const tf = post.get(id);
        const idf = Math.log(1 + (n - post.size + 0.5) / (post.size + 0.5));
        score += idf * (tf * (K1 + 1)) / (tf + K1 * (1 - B + B * (d.length / this.avgLength)));
        if (d.titleTokens.has(t)) titleHits++;
      }
      matches.push({ doc: d, score: Math.round(score * 1000) / 1000, titleHits });
    }
    matches.sort((a, b) => b.titleHits - a.titleHits || b.score - a.score || b.doc.time - a.doc.time || (a.doc.id < b.doc.id ? -1 : 1));
    return { tokens, matches };
  }

  // Reads a chat's file again (path re-checked first) and splits it.
  async readChat(doc) {
    const got = await readInside(this.root, doc.file);
    const { fields, body } = parseFrontMatter(got.text);
    return { fields, body };
  }
}

// Up to `max` windows of about `chars` characters around the query words in
// body. Each window is on one line of whitespace-collapsed text, starts and
// ends on a word boundary when it can, and says where it was cut with "...".
export function snippets(body, tokens, { max = 3, chars = 300 } = {}) {
  const want = new Set(tokens);
  const spans = tokenSpans(body, "index").filter((s) => want.has(s.token));
  if (!spans.length) return [];
  // First the first hit of each query word, then the remaining hits in order.
  const order = [];
  const seen = new Set();
  const firsts = new Set();
  for (const s of spans) if (!seen.has(s.token)) { seen.add(s.token); order.push(s); firsts.add(s); }
  for (const s of spans) if (!firsts.has(s)) order.push(s);
  const windows = [];
  for (const s of order) {
    if (windows.length >= max) break;
    if (windows.some((w) => s.start >= w.start && s.end <= w.end)) continue;
    let start = Math.max(0, s.start - Math.floor((chars - (s.end - s.start)) / 2));
    let end = Math.min(body.length, start + chars);
    start = Math.max(0, end - chars);
    if (windows.some((w) => start < w.end && end > w.start)) {
      // Overlaps a window already taken: shift it past that window if room is left.
      const clash = windows.find((w) => start < w.end && end > w.start);
      if (s.start >= clash.end) { start = clash.end; end = Math.min(body.length, start + chars); }
      else if (s.end <= clash.start) { end = clash.start; start = Math.max(0, end - chars); }
      else continue;
      if (windows.some((w) => start < w.end && end > w.start)) continue;
    }
    windows.push({ start, end });
  }
  windows.sort((a, b) => a.start - b.start);
  return windows.map(({ start, end }) => {
    let a = start, z = end;
    if (a > 0) { const sp = body.slice(a, Math.min(z, a + 30)).search(/\s/); if (sp >= 0) a += sp + 1; }
    if (z < body.length) { const tail = body.slice(Math.max(a, z - 30), z); const sp = tail.search(/\s\S*$/); if (sp >= 0) z = Math.max(a, z - 30) + sp; }
    // Never cut a surrogate pair.
    if (a > 0 && /[\uDC00-\uDFFF]/.test(body[a] || "")) a++;
    if (z < body.length && /[\uD800-\uDBFF]/.test(body[z - 1] || "")) z--;
    const text = body.slice(a, z).replace(/\s+/g, " ").trim();
    return (a > 0 ? "..." : "") + text + (z < body.length ? "..." : "");
  });
}
