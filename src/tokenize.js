// Tokenizer ported from the extension's src/store/search.js (Threadkeep 2.0)
// so the server matches words the same way as the library page: text is cut
// into runs of letters and digits; Chinese, Japanese and Korean runs give one
// token per character plus one per pair of neighbouring characters (bigrams),
// and a query of two or more such characters looks for its bigrams. Other runs
// are words: NFKC, lower case, accents removed for Latin, Greek and Cyrillic.
// Words of one character and tokens over 40 characters are left out.
// Keep in step with ventures/browser-extensions/threadkeep/src/store/search.js.

export const MAX_TOKEN_CHARS = 40;

const RUN = /[\p{L}\p{N}\p{M}]+/gu;
const CJK = /[\p{scx=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{scx=Hangul}]+/gu;
const ONLY_LGC = /^[\p{sc=Latin}\p{sc=Greek}\p{sc=Cyrillic}\p{N}\p{M}\p{sc=Common}\p{sc=Inherited}]*$/u;

function foldWord(s) {
  let w = s.normalize("NFKC");
  if (ONLY_LGC.test(w)) w = w.normalize("NFD").replace(/\p{M}+/gu, "");
  return w.toLowerCase();
}
const foldChar = (c) => c.normalize("NFKC").toLowerCase();

// Token spans of a text: [{ token, start, end }] with start and end as offsets
// in the text. mode "index" gives CJK unigrams and bigrams; mode "query" gives
// bigrams for runs of two or more.
export function tokenSpans(text, mode = "index") {
  const out = [];
  if (typeof text !== "string" || !text) return out;
  const word = (s, start) => {
    const t = foldWord(s);
    if ([...t].length >= 2 && t.length <= MAX_TOKEN_CHARS) out.push({ token: t, start, end: start + s.length });
  };
  for (const m of text.matchAll(RUN)) {
    const run = m[0], base = m.index;
    let last = 0;
    for (const c of run.matchAll(CJK)) {
      if (c.index > last) word(run.slice(last, c.index), base + last);
      const chars = [];
      let off = base + c.index;
      for (const ch of c[0]) { chars.push({ t: foldChar(ch), start: off, end: off + ch.length }); off += ch.length; }
      if (mode === "index" || chars.length === 1) for (const x of chars) out.push({ token: x.t, start: x.start, end: x.end });
      for (let i = 0; i + 1 < chars.length; i++) out.push({ token: chars[i].t + chars[i + 1].t, start: chars[i].start, end: chars[i + 1].end });
      last = c.index + c[0].length;
    }
    if (last < run.length) word(run.slice(last), base + last);
  }
  return out;
}

export const tokenize = (text) => tokenSpans(text, "index").map((s) => s.token);

// The distinct tokens a query looks for, in the order typed.
export function queryTokens(query) {
  const seen = new Set();
  for (const s of tokenSpans(typeof query === "string" ? query : "", "query")) seen.add(s.token);
  return [...seen];
}
