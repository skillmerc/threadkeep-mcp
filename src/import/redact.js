// Removes secrets from kept text, in memory, before an import file is written
// (IMPORT-SPEC-3.1 section 2.5). Each match becomes "[secret removed]"; for
// .env lines and key-like assignments the name stays ("NAME=[secret removed]").
// Best effort: the keep rules (tool output and file contents are never kept)
// are the main guard. The pass is idempotent: running it on its own output
// changes nothing and counts 0.

export const REMOVED = "[secret removed]";

// Words that make a name secret-looking, matched against the name's parts
// (split on _ . - and camelCase), so AUTHOR or MONKEY never match.
const NAME_WORDS = new Set([
  "key", "keys", "apikey", "token", "tokens", "secret", "secrets", "password", "passwords",
  "passwd", "pass", "passphrase", "pwd", "credential", "credentials", "auth", "private", "dsn",
]);

export function nameParts(name) {
  return String(name)
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[\s_.-]+/)
    .filter(Boolean)
    .map((p) => p.toLowerCase());
}

export function isSecretName(name) {
  const parts = nameParts(name);
  if (parts.some((p) => NAME_WORDS.has(p))) return true;
  return parts.join("_") === "database_url";
}

const NOT_KEY_CHAR = "(?<![A-Za-z0-9_-])";
const END_KEY = "(?![A-Za-z0-9_-])";

// Provider key shapes. Kept as sources so the test files can be scanned with
// the same list (no secret-shaped string may be committed).
export const PROVIDER_KEYS = [
  "sk-ant-[A-Za-z0-9_-]{20,}",
  "sk-proj-[A-Za-z0-9_-]{20,}",
  "sk-(?=[A-Za-z0-9_-]*[0-9])[A-Za-z0-9_-]{20,}",
  "(?:AKIA|ASIA)[0-9A-Z]{16}",
  "AIza[0-9A-Za-z_-]{35}",
  "gh[pousr]_[A-Za-z0-9]{36,}",
  "github_pat_[A-Za-z0-9_]{60,}",
  "glpat-[A-Za-z0-9_-]{20,}",
  "xox[abprs]-[A-Za-z0-9-]{10,}",
  "(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}",
  "npm_[A-Za-z0-9]{36,}",
  "hf_[A-Za-z0-9]{30,}",
  "sbp_[A-Za-z0-9]{20,}",
  "GOCSPX-[A-Za-z0-9_-]{24,}",
  "whsec_[A-Za-z0-9+/=]{24,}",
  "hooks\\.slack\\.com/services/T[A-Z0-9]{8,}/B[A-Z0-9]{8,}/[A-Za-z0-9]{20,}",
];
const PROVIDER_RE = new RegExp(`${NOT_KEY_CHAR}(?:${PROVIDER_KEYS.join("|")})${END_KEY}`, "g");
const JWT_RE = /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{7,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/g;
const PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----(?:[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|(?:\r?\n[A-Za-z0-9+/=:, -]+)*)/g;
const AUTH_HEADER_RE =
  /\b((?:Proxy-)?Authorization["']?[ \t]*[:=][ \t]*["']?(?:Bearer|Basic|Token|Digest)[ \t]+)(?!\[secret removed\])[A-Za-z0-9._~+/=-]{4,}/gi;
const BEARER_RE = /\b(Bearer[ \t]+)(?!\[secret removed\])[A-Za-z0-9._~+/-]{20,}=*/g;
const API_KEY_HEADER_RE = /\b((?:x-api-key|api-key|x-auth-token)["']?[ \t]*:[ \t]*["']?)(?!\[secret removed\])[^\s"',;]{8,}/gi;
const URL_PASSWORD_RE = /\b([a-z][a-z0-9+.-]*:\/\/)[^\s:@/[\]]+:[^\s@/]+@(?=[^\s@])/gi;
const ENV_LINE_RE = /^([ \t]*(?:export[ \t]+)?)([A-Z_][A-Z0-9_]*)([ \t]*=[ \t]*)(\S.*)$/gm;
const ASSIGN_RE =
  /(?<![\w$.-])(["']?)([A-Za-z_][A-Za-z0-9_.-]*)\1([ \t]*[:=][ \t]*)(["']?)(?![$<[])([^\s"'`,;)}\]]{12,})\4/g;
const NEAR_WORD_RE =
  /(?<![A-Za-z])(key|keys|apikey|token|tokens|secret|secrets|password|passwd|pwd|credential|credentials|auth|private|dsn)(?![a-z])([^\n]{0,40}?)(?<![A-Za-z0-9+/_=-])([A-Za-z0-9+/_=-]{32,})/gi;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function entropy(s) {
  const counts = new Map();
  for (const ch of s) counts.set(ch, (counts.get(ch) || 0) + 1);
  let h = 0;
  for (const n of counts.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function placeholder(value) {
  const v = value.replace(/^["']|["']$/g, "");
  return v === "" || v.startsWith("$") || v.startsWith("<") || v.startsWith(REMOVED) || /^[x*.]+$/i.test(v);
}

// Returns { text, count, kinds } where kinds counts by kind:
// "private key", "auth header", "API key", "token", ".env line", "password in a link", "secret value".
export function redact(input) {
  let text = String(input ?? "");
  const kinds = {};
  let count = 0;
  const hit = (kind) => {
    kinds[kind] = (kinds[kind] || 0) + 1;
    count++;
  };

  text = text.replace(PRIVATE_KEY_RE, () => (hit("private key"), REMOVED));
  text = text.replace(AUTH_HEADER_RE, (m, head) => (hit("auth header"), head + REMOVED));
  text = text.replace(API_KEY_HEADER_RE, (m, head) => (hit("auth header"), head + REMOVED));
  text = text.replace(BEARER_RE, (m, head) => (hit("auth header"), head + REMOVED));
  text = text.replace(PROVIDER_RE, () => (hit("API key"), REMOVED));
  text = text.replace(JWT_RE, () => (hit("token"), REMOVED));
  text = text.replace(ENV_LINE_RE, (m, lead, name, eq, value) => {
    if (!isSecretName(name) || placeholder(value.trim())) return m;
    hit(".env line");
    return `${lead}${name}=${REMOVED}`;
  });
  text = text.replace(ASSIGN_RE, (m, q1, name, sep, q2, value) => {
    if (!isSecretName(name)) return m;
    if (/^[A-Za-z_$][\w$]*(?:\.[\w$]+)+$/.test(value)) return m; // process.env.API_KEY and the like
    hit("secret value");
    return `${q1}${name}${q1}${sep}${q2}${REMOVED}${q2}`;
  });
  text = text.replace(URL_PASSWORD_RE, (m, scheme) => (hit("password in a link"), `${scheme}${REMOVED}@`));
  text = text.replace(NEAR_WORD_RE, (m, word, gap, run, offset, whole) => {
    if (UUID.test(run)) return m;
    const before = whole.slice(Math.max(0, offset + word.length + gap.length - 7), offset + word.length + gap.length);
    if (before.endsWith("base64,")) return m;
    const rightAfter = /^["'\s:=]*$/.test(gap);
    const isHex = /^[0-9a-f]+$/i.test(run);
    if (isHex ? !rightAfter : entropy(run) <= 4.0) return m;
    hit("secret value");
    return `${word}${gap}${REMOVED}`;
  });
  return { text, count, kinds };
}

const LABELS = {
  "API key": ["API key", "API keys"],
  ".env line": [".env line", ".env lines"],
  "private key": ["private key", "private keys"],
  token: ["token", "tokens"],
  "auth header": ["auth header", "auth headers"],
  "password in a link": ["password in a link", "passwords in links"],
  "secret value": ["other secret", "other secrets"],
};
const ORDER = ["API key", ".env line", "private key", "token", "auth header", "password in a link", "secret value"];

// { "API key": 4, ".env line": 2, "private key": 1 } -> "4 API keys, 2 .env lines, 1 private key"
export function describeKinds(kinds) {
  const parts = [];
  for (const k of ORDER) {
    const n = kinds?.[k] || 0;
    if (n > 0) parts.push(`${n} ${LABELS[k][n === 1 ? 0 : 1]}`);
  }
  return parts.join(", ");
}

export function addKinds(into, kinds) {
  for (const [k, n] of Object.entries(kinds || {})) into[k] = (into[k] || 0) + n;
  return into;
}
