import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { BIN, NO_NETWORK_URL, makeLibrary } from "./helpers.mjs";

// Raw JSON-RPC over the child's pipes, no SDK client in between, so every
// byte the server writes to stdout is checked. A preload also fires a stray
// console.log after start: the server must route it to stderr.
test("stdout carries only JSON-RPC, even with refused entries and a stray console.log", async (t) => {
  const lib = makeLibrary();
  t.after(lib.cleanup);
  const noisy = path.join(lib.parent, "noisy.mjs");
  // The stray calls fire once the server has started (its first line swaps console.log),
  // or after 3 s if it never does, which then shows up on stdout and fails the test.
  // A bare setTimeout(0) ran before the bin's first line on Node 20 (seen in CI 28 Nov 2026).
  fs.writeFileSync(noisy, [
    "const orig = console.log, t0 = Date.now();",
    "const fire = () => { console.log(\"STRAY_LOG\"); console.info(\"STRAY_INFO\"); };",
    "const tick = () => (console.log !== orig || Date.now() - t0 > 3000 ? fire() : setTimeout(tick, 5));",
    "setTimeout(tick, 0);",
  ].join("\n") + "\n");
  const child = spawn(process.execPath, ["--import", NO_NETWORK_URL, "--import", pathToFileURL(noisy).href, BIN, "--dir", lib.root], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  t.after(() => child.kill());
  let out = "";
  let err = "";
  child.stdout.on("data", (d) => { out += d; });
  child.stderr.on("data", (d) => { err += d; });

  const send = (m) => child.stdin.write(JSON.stringify(m) + "\n");
  const waitFor = (pred, ms = 10000) => new Promise((resolve, reject) => {
    const t0 = Date.now();
    const tick = () => (pred() ? resolve() : Date.now() - t0 > ms ? reject(new Error(`timeout; stderr: ${err}`)) : setTimeout(tick, 20));
    tick();
  });
  const responses = () => out.split("\n").filter(Boolean).map((l) => JSON.parse(l));

  send({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "purity", version: "0" } } });
  await waitFor(() => out.includes('"id":1'));
  send({ jsonrpc: "2.0", method: "notifications/initialized" });
  send({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} });
  send({ jsonrpc: "2.0", id: 3, method: "ping" });
  send({ jsonrpc: "2.0", id: 4, method: "no/such/method" });
  send({ jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "search_chats", arguments: {} } });
  await waitFor(() => [2, 3, 4, 5].every((id) => out.includes(`"id":${id}`)));
  await waitFor(() => err.includes("STRAY_INFO"));
  child.stdin.end();
  await new Promise((r) => child.on("exit", r));

  assert.ok(out.endsWith("\n"));
  for (const line of out.split("\n").filter(Boolean)) {
    const m = JSON.parse(line); // throws on any non-JSON byte
    assert.equal(m.jsonrpc, "2.0", line);
    assert.ok("result" in m || "error" in m || "method" in m, line);
  }
  const byId = Object.fromEntries(responses().filter((m) => m.id !== undefined).map((m) => [m.id, m]));
  assert.equal(byId[1].result.serverInfo.name, "threadkeep-mcp");
  assert.deepEqual(byId[2].result.tools.map((x) => x.name).sort(), ["get_chat", "get_note", "get_project", "list_chats", "list_projects", "search_chats"]);
  assert.deepEqual(byId[3].result, {});
  assert.equal(byId[4].error.code, -32601);
  assert.ok(byId[5].error || byId[5].result?.isError, "search_chats without a query is an error");
  assert.doesNotMatch(out, /STRAY_|refused|serving/);
  assert.match(err, /STRAY_LOG/);
  assert.match(err, /refused index entry/);
  assert.doesNotMatch(err, /NETWORK BLOCKED/);
});
