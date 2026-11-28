// npm test: runs every test/*.test.mjs with the no-network preload in NODE_OPTIONS,
// so the test runner, each test file and every server child a test starts load it
// (MEMORY-SPEC 1.3 and 5: the server must work with no network at all).
// Extra arguments go to node --test, for example: npm test -- --test-name-pattern=search
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PKG, NO_NETWORK } from "./helpers.mjs";

const files = fs.readdirSync(path.join(PKG, "test")).filter((f) => f.endsWith(".test.mjs")).sort();
const preload = `--import=${pathToFileURL(NO_NETWORK).href}`;
const env = { ...process.env, NODE_OPTIONS: [process.env.NODE_OPTIONS, preload].filter(Boolean).join(" ") };
const r = spawnSync(process.execPath, ["--test", ...process.argv.slice(2), ...files.map((f) => path.join("test", f))], {
  cwd: PKG,
  env,
  stdio: "inherit",
});
if (r.error) {
  console.error(`could not start node --test: ${r.error.message}`);
  process.exit(1);
}
process.exit(r.status ?? 1);
