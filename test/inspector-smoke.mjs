// MCP Inspector command-line smoke test. CI only: npx downloads the Inspector, so it is
// not part of npm test (which has the network blocked). The server it starts still loads
// the no-network preload. Needs Node ^22.23.4, ^24.22.1 or >=26.12.1 (the Inspector's floor).
//   node test/inspector-smoke.mjs
// Exit 0 when tools/list shows the three tools and search_chats finds the fixture chat.
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { BIN, FIXTURE, NO_NETWORK, IDS } from "./helpers.mjs";

const INSPECTOR = "@modelcontextprotocol/inspector@2.17.0"; // pinned exact version
const TARGET = [process.execPath, `--import=${pathToFileURL(NO_NETWORK).href}`, BIN, "--dir", FIXTURE];

// Under --cli, everything before "--" is the server command, everything after is the Inspector's.
function inspect(args) {
  const argv = ["-y", INSPECTOR, "--cli", ...TARGET, "--", ...args, "--format", "json"];
  const r = spawnSync("npx", argv, { encoding: "utf8", timeout: 240000, shell: process.platform === "win32" });
  if (r.error || r.status !== 0) {
    console.error(`FAIL inspector ${args.join(" ")}: exit ${r.status} ${r.error?.message ?? ""}\n${r.stderr}\n${r.stdout}`);
    process.exit(1);
  }
  try {
    return JSON.parse(r.stdout).result;
  } catch {
    console.error(`FAIL inspector ${args.join(" ")}: stdout is not one JSON object\n${r.stdout}`);
    process.exit(1);
  }
}

const fail = (msg) => {
  console.error(`FAIL ${msg}`);
  process.exit(1);
};

const list = inspect(["--method", "tools/list"]);
const names = (list?.tools ?? []).map((x) => x.name).sort().join(",");
if (names !== "get_chat,list_chats,search_chats") fail(`tools/list gave [${names}]`);
console.log(`ok tools/list: ${names}`);

const call = inspect(["--method", "tools/call", "--tool-name", "search_chats", "--tool-arg", "query=sourdough"]);
if (call?.isError) fail(`search_chats returned an error: ${JSON.stringify(call.content)}`);
let found;
try {
  found = JSON.parse(call.content[0].text).results.map((x) => x.id);
} catch {
  fail(`search_chats answer is not the expected JSON: ${JSON.stringify(call)}`);
}
if (found[0] !== IDS.sourdough) fail(`search_chats "sourdough" gave [${found.join(", ")}]`);
console.log(`ok tools/call search_chats "sourdough": ${found.join(", ")}`);
console.log(`PASS Inspector ${INSPECTOR} smoke against test/fixtures/memory`);
