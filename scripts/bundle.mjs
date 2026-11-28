// Builds dist/threadkeep-mcp-<version>.mcpb, the one-click bundle for Claude Desktop (task 1955, M-12).
//   node scripts/bundle.mjs [--out <file.mcpb>]
// Steps: check manifest.json against package.json and the tools the server registers; copy the
// package (no tests, no scripts) to a temp folder; npm ci with production dependencies only;
// mcpb validate; mcpb pack (official CLI, exact version below); check the bundle's file list;
// unpack it and start the server exactly as manifest.json tells Claude Desktop to, against the
// test fixture folder, and check initialize and tools/list; write <file>.sha256.
// Exit code 0 only if every step passed. Made by SKILLMERC.
import { spawnSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const MCPB = "@anthropic-ai/mcpb@2.1.2"; // pinned exact version of the official CLI
const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURE = path.join(PKG, "test", "fixtures", "memory");
const COPY = ["manifest.json", "icon.png", "package.json", "package-lock.json", "README.md", "LICENSE", ".mcpbignore", "bin", "src"];
const MUST_HAVE = ["manifest.json", "icon.png", "package.json", "LICENSE", "bin/threadkeep-mcp.js", "src/server.js",
  "node_modules/@modelcontextprotocol/sdk/package.json", "node_modules/zod/package.json"];
const MUST_NOT = [/^test\//, /fixtures/, /^scripts\//, /^dist\//, /\.mcpb$/, /\.test\.m?js$/, /\.bak-/];

const win = process.platform === "win32";
const fail = (msg) => { console.error("bundle: FAIL " + msg); process.exit(1); };
const step = (msg) => console.error("bundle: " + msg);
const run = (cmd, args, cwd) => {
  const r = spawnSync(cmd, args, { cwd, stdio: ["ignore", "inherit", "inherit"], shell: win });
  if (r.status !== 0) fail(`${cmd} ${args.join(" ")} exited ${r.status}`);
};
const read = (cmd, args) => {
  const r = spawnSync(cmd, args, { encoding: "utf8", shell: win });
  if (r.status !== 0) fail(`${cmd} ${args.join(" ")} exited ${r.status}: ${r.stderr}`);
  return r.stdout;
};

const argv = process.argv.slice(2);
const pkg = JSON.parse(fs.readFileSync(path.join(PKG, "package.json"), "utf8"));
const manifest = JSON.parse(fs.readFileSync(path.join(PKG, "manifest.json"), "utf8"));
const outAt = argv.indexOf("--out");
if (outAt >= 0 && !argv[outAt + 1]) fail("--out needs a file name");
const out = path.resolve(outAt >= 0 ? argv[outAt + 1] : path.join(PKG, "dist", `threadkeep-mcp-${pkg.version}.mcpb`));

// 1. manifest.json agrees with the package and the server.
if (manifest.name !== pkg.name) fail(`manifest name ${manifest.name} is not package name ${pkg.name}`);
if (manifest.version !== pkg.version) fail(`manifest version ${manifest.version} is not package.json version ${pkg.version}`);
if (manifest.license !== pkg.license) fail(`manifest license ${manifest.license} is not package license ${pkg.license}`);
const nodeMin = (pkg.engines?.node || "").replace(/[^0-9.]/g, "").split(".")[0];
if (!String(manifest.compatibility?.runtimes?.node || "").includes(`>=${nodeMin}`)) fail(`manifest node runtime is not >=${nodeMin} as in package.json engines`);
if (manifest.server?.entry_point !== Object.values(pkg.bin)[0]) fail("manifest entry_point is not the package bin");
const registered = [...fs.readFileSync(path.join(PKG, "src", "tools.js"), "utf8").matchAll(/registerTool\(\s*"([a-z_]+)"/g)].map((m) => m[1]).sort();
const declared = manifest.tools.map((t) => t.name).sort();
if (registered.join() !== declared.join()) fail(`manifest tools [${declared}] differ from src/tools.js [${registered}]`);
step(`manifest ${manifest.name} ${manifest.version} matches package.json and the ${registered.length} tools in src/tools.js`);

// 2. Clean copy with production dependencies only.
const stage = fs.mkdtempSync(path.join(os.tmpdir(), "threadkeep-mcp-stage-"));
const unpacked = fs.mkdtempSync(path.join(os.tmpdir(), "threadkeep-mcp-unpacked-"));
const cleanup = () => { for (const d of [stage, unpacked]) fs.rmSync(d, { recursive: true, force: true }); };
process.on("exit", cleanup);
for (const f of COPY) fs.cpSync(path.join(PKG, f), path.join(stage, f), { recursive: true });
step("npm ci --omit=dev in a clean copy");
run("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], stage);

// 3. Official CLI: validate, then pack.
run("npx", ["-y", MCPB, "validate", path.join(stage, "manifest.json")]);
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.rmSync(out, { force: true });
run("npx", ["-y", MCPB, "pack", stage, out]);

// 4. File list: what must be in, what must stay out.
const entries = read("unzip", ["-Z1", out]).split(/\r?\n/).filter(Boolean);
for (const m of MUST_HAVE) if (!entries.includes(m)) fail(`bundle lacks ${m}`);
const bad = entries.filter((e) => !e.startsWith("node_modules/") && MUST_NOT.some((re) => re.test(e)));
if (bad.length) fail(`bundle holds files it must not: ${bad.slice(0, 10).join(", ")}`);
const devDeps = Object.keys(pkg.devDependencies || {}).filter((d) => entries.some((e) => e.startsWith(`node_modules/${d}/`)));
if (devDeps.length) fail(`bundle holds dev dependencies: ${devDeps.join(", ")}`);
// Every runtime file of every production dependency must be in the bundle (an unanchored ignore
// pattern such as dist/ silently drops node_modules/<dep>/dist).
const walk = (d, rel = "") => fs.readdirSync(d, { withFileTypes: true }).flatMap((x) =>
  x.isDirectory() ? walk(path.join(d, x.name), rel + x.name + "/") : [rel + x.name]);
const code = /\.(c|m)?js$|\.json$/;
const inZip = new Set(entries);
const missing = walk(path.join(stage, "node_modules"), "node_modules/")
  .filter((e) => code.test(e) && !e.startsWith("node_modules/.bin/") && !e.endsWith("package-lock.json") && !/\/tsconfig[^/]*\.json$/.test(e) && !inZip.has(e));
if (missing.length) fail(`bundle lacks ${missing.length} dependency files, for example ${missing.slice(0, 5).join(", ")}`);
step(`${entries.length} files in the bundle, every dependency file kept; no tests, fixtures, scripts or dev dependencies`);

// 5. Start the unpacked bundle the way Claude Desktop would, from manifest.json's mcp_config.
run("unzip", ["-q", out, "-d", unpacked]);
const sub = (s) => s.replaceAll("${__dirname}", unpacked).replaceAll("${user_config.memory_folder}", FIXTURE);
const mc = manifest.server.mcp_config;
const tools = await new Promise((resolve) => {
  const child = spawn(mc.command === "node" ? process.execPath : mc.command, mc.args.map(sub), { stdio: ["pipe", "pipe", "pipe"] });
  let buf = "", errText = "", done = false;
  const finish = (v) => { if (done) return; done = true; clearTimeout(timer); child.kill(); resolve(v); };
  const timer = setTimeout(() => finish({ error: "no tools/list answer in 20 s. stderr: " + errText.slice(-500) }), 20000);
  child.stderr.on("data", (d) => { errText += d; });
  child.on("exit", (code) => finish({ error: `server exited ${code}. stderr: ${errText.slice(-500)}` }));
  child.stdout.on("data", (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf("\n")) >= 0) {
      const lineText = buf.slice(0, i).trim(); buf = buf.slice(i + 1);
      if (!lineText) continue;
      let msg;
      try { msg = JSON.parse(lineText); } catch { return finish({ error: "stdout line is not JSON-RPC: " + lineText.slice(0, 120) }); }
      if (msg.id === 1) {
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
        child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }) + "\n");
      } else if (msg.id === 2) finish({ tools: msg.result?.tools || [], server: errText });
    }
  });
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "bundle-check", version: "1" } } }) + "\n");
});
if (tools.error) fail("unpacked bundle did not serve: " + tools.error);
const served = tools.tools.map((t) => t.name).sort();
if (served.join() !== declared.join()) fail(`unpacked bundle serves [${served}], manifest lists [${declared}]`);
const notReadOnly = tools.tools.filter((t) => t.annotations?.readOnlyHint !== true).map((t) => t.name);
if (notReadOnly.length) fail(`tools without readOnlyHint true: ${notReadOnly}`);
step(`unpacked bundle started from manifest mcp_config and served ${served.join(", ")} (all read-only)`);

// 6. Checksum for the download page.
const bytes = fs.readFileSync(out);
const sha = createHash("sha256").update(bytes).digest("hex");
fs.writeFileSync(out + ".sha256", `${sha}  ${path.basename(out)}\n`);
console.log(`bundle: PASS ${path.basename(out)} ${bytes.length} bytes sha256 ${sha}`);
