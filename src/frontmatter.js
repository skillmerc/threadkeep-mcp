// Reads the front matter block of a Threadkeep memory file (MEMORY-SPEC 2.2).
// Threadkeep writes every value as JSON (strings double-quoted and escaped,
// numbers, booleans, arrays), so each "key: value" line is read with
// JSON.parse, never with a YAML library. A line that is not valid JSON is
// skipped, so a hand-edited file can lose a field but never break the server.

const MAX_FM_LINES = 200;
const KEY = /^([A-Za-z_][A-Za-z0-9_]*):[ \t]?(.*)$/;

export function parseFrontMatter(text) {
  const src = typeof text === "string" ? text.replace(/^\uFEFF/, "") : "";
  const fields = {};
  if (!/^---\r?\n/.test(src)) return { fields, body: src };
  let pos = src.indexOf("\n") + 1;
  for (let n = 0; n < MAX_FM_LINES && pos < src.length; n++) {
    const nl = src.indexOf("\n", pos);
    const line = (nl < 0 ? src.slice(pos) : src.slice(pos, nl)).replace(/\r$/, "");
    const next = nl < 0 ? src.length : nl + 1;
    if (line === "---") return { fields, body: src.slice(next) };
    const m = KEY.exec(line);
    if (m && !(m[1] in fields)) {
      try {
        fields[m[1]] = JSON.parse(m[2]);
      } catch {
        // not JSON: skipped on purpose
      }
    }
    pos = next;
  }
  // No closing fence: treat the whole file as body.
  return { fields: {}, body: src };
}
