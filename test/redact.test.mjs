// Redactor: one positive and one negative case per kind, idempotence, code
// fences, titles. Every fake secret is built from parts at run time, so no
// secret-shaped string is ever stored in this file.
import { test } from "node:test";
import assert from "node:assert/strict";
import { redact, describeKinds, isSecretName, REMOVED } from "../src/import/redact.js";

const rep = (s, n) => s.repeat(n);
const fake = {
  anthropic: () => "sk-" + "ant-" + "api03-" + rep("Ab1", 14),
  proj: () => "sk-" + "proj-" + rep("Zq9", 10),
  openai: () => "sk-" + rep("a1B2", 6),
  aws: () => "AK" + "IA" + rep("7Q", 8),
  awsTemp: () => "AS" + "IA" + rep("Z3", 8),
  google: () => "AI" + "za" + rep("x9_", 11) + "Qw",
  github: () => "gh" + "p_" + rep("a1", 18),
  githubPat: () => "github" + "_pat_" + rep("11AB", 16),
  gitlab: () => "gl" + "pat-" + rep("q1", 10),
  slack: () => "xo" + "xb-" + "1234-5678-" + rep("ab", 6),
  stripe: () => "sk" + "_live_" + rep("4eC3", 5),
  npm: () => "np" + "m_" + rep("Ab3", 12),
  hf: () => "h" + "f_" + rep("Cd5", 11),
  supabase: () => "sb" + "p_" + rep("0f", 20),
  jwt: () => "ey" + "J" + rep("hbGci", 3) + "." + "ey" + "J" + rep("zdWIi", 3) + "." + rep("SflKx", 4),
  pemBody: () => "MIIEow" + rep("IBAAKC", 5) + "\n" + rep("Qx7+", 12) + "\n" + "ab==",
};
const pem = (label) =>
  ["-----" + "BEGIN " + label + "PRIVATE" + " KEY-----", fake.pemBody(), "-----" + "END " + label + "PRIVATE" + " KEY-----"].join("\n");

const removedOnce = (input, kind) => {
  const r = redact(input);
  assert.equal(r.count, 1, `one hit in: ${JSON.stringify(r.text)}`);
  if (kind) assert.equal(r.kinds[kind], 1, JSON.stringify(r.kinds));
  assert.ok(r.text.includes(REMOVED));
  return r;
};
const untouched = (input) => {
  const r = redact(input);
  assert.equal(r.count, 0, `no hit expected in: ${JSON.stringify(input)} got ${JSON.stringify(r.text)}`);
  assert.equal(r.text, input);
};

test("private key blocks (RSA, EC, OPENSSH, PGP, plain), cut and not", () => {
  for (const label of ["RSA ", "EC ", "OPENSSH ", "ENCRYPTED ", ""]) {
    const r = removedOnce(`before\n${pem(label)}\nafter`, "private key");
    assert.equal(r.text, `before\n${REMOVED}\nafter`);
  }
  const pgp = "-----" + "BEGIN PGP " + "PRIVATE KEY BLOCK-----\n" + fake.pemBody() + "\n-----" + "END PGP " + "PRIVATE KEY BLOCK-----";
  assert.equal(removedOnce(pgp, "private key").text, REMOVED);
  const cut = "```\n" + "-----" + "BEGIN RSA " + "PRIVATE KEY-----\n" + fake.pemBody() + "\n```";
  assert.equal(removedOnce(cut, "private key").text, "```\n" + REMOVED + "\n```");
  untouched("-----BEGIN PUBLIC KEY-----\nMIIBIjAN\n-----END PUBLIC KEY-----");
  untouched("-----BEGIN CERTIFICATE-----\nMIIBIjAN\n-----END CERTIFICATE-----");
});

test("provider keys", () => {
  for (const [name, make] of Object.entries(fake)) {
    if (["jwt", "pemBody"].includes(name)) continue;
    const r = removedOnce(`my key is ${make()} ok`, "API key");
    assert.equal(r.text, `my key is ${REMOVED} ok`, name);
  }
  untouched("run sk-learn and task-runner-for-everything-in-this-repo");
  untouched("the AKIA prefix marks AWS access keys");
  untouched("use npm_config_cache and hf_hub_download");
  untouched("ghp_ tokens start with that prefix");
});

test("JWTs", () => {
  const r = removedOnce(`cookie value ${fake.jwt()} end`, "token");
  assert.equal(r.text, `cookie value ${REMOVED} end`);
  untouched("eyJ is how base64 JSON starts; eyJhbGci.short.x is not a token");
});

test("Authorization, Bearer and x-api-key headers", () => {
  const tok = rep("Tk9z", 6);
  assert.equal(removedOnce(`Authorization: Bearer ${tok}`, "auth header").text, `Authorization: Bearer ${REMOVED}`);
  assert.equal(removedOnce(`-H "authorization: Basic ${tok}=="`, "auth header").text, `-H "authorization: Basic ${REMOVED}"`);
  assert.equal(removedOnce(`curl -H 'x-api-key: ${tok}'`, "auth header").text, `curl -H 'x-api-key: ${REMOVED}'`);
  assert.equal(removedOnce(`send Bearer ${tok} along`, "auth header").text, `send Bearer ${REMOVED} along`);
  untouched("Add an Authorization header with a Bearer token.");
  untouched("the Bearer scheme is defined in RFC 6750");
});

test(".env lines keep the name", () => {
  const v = "hunter" + "2pass";
  assert.equal(removedOnce(`DB_PASSWORD=${v}`, ".env line").text, `DB_PASSWORD=${REMOVED}`);
  assert.equal(removedOnce(`export SERVICE_TOKEN="${v}"`, ".env line").text, `export SERVICE_TOKEN=${REMOVED}`);
  assert.equal(removedOnce(`  SENTRY_DSN = ${v}`, ".env line").text, `  SENTRY_DSN=${REMOVED}`);
  assert.equal(removedOnce(`DATABASE_URL=${v}`, ".env line").text, `DATABASE_URL=${REMOVED}`);
  untouched("AUTHOR=Kyle\nNODE_ENV=production\nPORT=3000\nMONKEY=banana");
  untouched("API_KEY=$API_KEY\nSECRET_KEY=\nTOKEN=<your token>\nPASSWORD=xxxx");
  untouched("  token = response.data.token;");
});

test("passwords in links keep scheme and host", () => {
  const pw = "s3cr" + "etPw";
  assert.equal(
    removedOnce(`connect to postgres://admin:${pw}@db.example.com:5432/app now`, "password in a link").text,
    `connect to postgres://${REMOVED}@db.example.com:5432/app now`,
  );
  untouched("see https://example.com/a:b@c and mailto:me@example.com and git@github.com:org/repo.git");
  untouched("https://user@example.com/path");
});

test("key-like assignments in code (12+ char values)", () => {
  const v = "q8Z" + rep("rT5", 4);
  assert.equal(removedOnce(`{"api_key": "${v}"}`, "secret value").text, `{"api_key": "${REMOVED}"}`);
  assert.equal(removedOnce(`const apiKey = '${v}';`, "secret value").text, `const apiKey = '${REMOVED}';`);
  assert.equal(removedOnce(`password: ${v}`, "secret value").text, `password: ${REMOVED}`);
  untouched("const apiKey = process.env.OPENAI_API_KEY;");
  untouched('{"token": "short"}');
  untouched('{"author": "someone-with-a-long-name"}');
});

test("high entropy near a key word; git ids, UUIDs, pictures and tables untouched", () => {
  const run = "Zx8" + "q7Lm2Np4Rs6Tv9Wb1Yc3De5Fg0Hj+Kk/Aa";
  assert.equal(removedOnce(`the signing secret is ${run}`, "secret value").text, `the signing secret is ${REMOVED}`);
  const hex = rep("3f2a9c1d", 8);
  assert.equal(removedOnce(`token ${hex}`).count, 1);
  untouched(`commit ${hex.slice(0, 40)} fixed the key handling`);
  untouched(`private key fingerprint below\n\nsha256 ${hex}`);
  untouched(`see the key in 0b6f1c2e-1111-2222-3333-444455556666`);
  untouched(`![key diagram](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==)`);
  const table = ["| key | token | secret |", "|" + rep("-", 40) + "|" + rep("-", 40) + "|" + rep("-", 40) + "|"]
    .concat(Array.from({ length: 30 }, (_, i) => `| row ${i} | value ${i} | text ${i} |`))
    .join("\n");
  untouched(table);
});

test("secret inside a code fence: removed, fence intact", () => {
  const input = ["```bash", `export OPENAI_API_KEY=${fake.proj()}`, `curl -H "Authorization: Bearer ${rep("Tk9z", 6)}" https://example.com`, "```"].join("\n");
  const r = redact(input);
  assert.equal(r.count, 2);
  assert.equal(r.text, ["```bash", `export OPENAI_API_KEY=${REMOVED}`, `curl -H "Authorization: Bearer ${REMOVED}" https://example.com`, "```"].join("\n"));
});

test("idempotent: a second pass changes nothing and counts 0", () => {
  const input = [
    pem("RSA "),
    `key ${fake.anthropic()}`,
    `jwt ${fake.jwt()}`,
    `DB_PASSWORD=${"hunter" + "2pass"}`,
    `postgres://a:${"b" + "cdef"}@h/x`,
    `Authorization: Bearer ${rep("Tk9z", 6)}`,
    `"apiKey": "${"q8Z" + rep("rT5", 4)}"`,
  ].join("\n");
  const once = redact(input);
  assert.equal(once.count, 7);
  const twice = redact(once.text);
  assert.equal(twice.count, 0);
  assert.equal(twice.text, once.text);
});

test("a title holding a key is redacted; summary line wording", () => {
  const r = redact(`Rotate ${fake.github()} today`);
  assert.equal(r.text, `Rotate ${REMOVED} today`);
  assert.equal(describeKinds({ "API key": 4, ".env line": 2, "private key": 1 }), "4 API keys, 2 .env lines, 1 private key");
  assert.equal(describeKinds({}), "");
  assert.equal(isSecretName("AUTHOR"), false);
  assert.equal(isSecretName("privateKey"), true);
});
