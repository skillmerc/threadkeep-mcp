import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { BIN, NO_NETWORK_URL, PKG, SITE_DIRS, makeLibrary } from "./helpers.mjs";

// The site filter takes the site id the extension writes into front matter.
// This reads the writer's SITE_DIRS (the extension's src/memory/format.js) and checks
// that the test helpers and the site description an AI app sees both match it, so a
// new site or a renamed id in the writer fails here instead of silently matching nothing.
const FORMAT_JS = path.resolve(PKG, "..", "threadkeep", "src", "memory", "format.js");

function writerSiteDirs() {
  const src = fs.readFileSync(FORMAT_JS, "utf8");
  const m = src.match(/export const SITE_DIRS = Object\.freeze\(\{([^}]*)\}\)/);
  assert.ok(m, "SITE_DIRS not found in format.js");
  return Object.fromEntries([...m[1].matchAll(/(\w+)\s*:\s*"([^"]+)"/g)].map((x) => [x[1], x[2]]));
}

test("site ids: helpers and the tools' site description match the extension writer", { skip: !fs.existsSync(FORMAT_JS) && "extension source not next to this package" }, async (t) => {
  const dirs = writerSiteDirs();
  assert.deepEqual(SITE_DIRS, dirs);

  const lib = makeLibrary();
  t.after(lib.cleanup);
  const client = new Client({ name: "threadkeep-mcp-test", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", NO_NETWORK_URL, BIN, "--dir", lib.root], stderr: "pipe" }));
  const { tools } = await client.listTools();
  for (const name of ["search_chats", "list_chats"]) {
    const desc = tools.find((x) => x.name === name).inputSchema.properties.site.description;
    const ids = [...desc.matchAll(/"([a-z0-9-]+)"/g)].map((x) => x[1]);
    assert.deepEqual(ids, Object.keys(dirs), `${name} site description lists the stored ids`);
    for (const [id, dir] of Object.entries(dirs)) if (id !== dir) assert.ok(desc.includes(`${dir}/ folder`), `${name} names the ${dir}/ folder of ${id}`);
  }
});
