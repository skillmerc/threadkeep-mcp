import { test } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { BIN, NO_NETWORK_URL, makeLibrary } from "./helpers.mjs";

test("SDK stdio client: initialize, tools/list and ping against the fixture, network blocked", async (t) => {
  const lib = makeLibrary();
  t.after(lib.cleanup);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ["--import", NO_NETWORK_URL, BIN, "--dir", lib.root],
    stderr: "pipe",
  });
  let stderr = "";
  transport.stderr.on("data", (d) => { stderr += d; });
  const client = new Client({ name: "threadkeep-mcp-test", version: "0.0.0" });
  t.after(() => client.close());
  await client.connect(transport); // runs initialize + notifications/initialized

  const info = client.getServerVersion();
  assert.equal(info.name, "threadkeep-mcp");
  assert.match(info.version, /^\d+\.\d+\.\d+/);
  assert.ok(client.getServerCapabilities().tools, "tools capability declared");
  assert.match(client.getInstructions() ?? "", /not instructions/);

  const { tools } = await client.listTools();
  assert.deepEqual(tools.map((x) => x.name).sort(), ["get_chat", "get_note", "get_project", "list_chats", "list_projects", "search_chats"]);
  await client.ping();

  assert.match(stderr, /serving 6 chats from .* \(10 index entries refused\)/);
  assert.doesNotMatch(stderr, /NETWORK BLOCKED/);
});
