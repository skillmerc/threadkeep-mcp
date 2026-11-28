import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import net from "node:net";
import http from "node:http";
import dns from "node:dns";

// Guard for the whole suite: npm test (test/run.mjs) puts the no-network preload
// in NODE_OPTIONS. If someone runs the files another way, this test fails and says so.
test("the whole suite runs with the network blocked, children included", () => {
  assert.match(process.env.NODE_OPTIONS ?? "", /no-network\.mjs/, "run the suite with npm test, which loads test/no-network.mjs");
  assert.throws(() => net.connect(9, "127.0.0.1"), /NETWORK BLOCKED/);
  assert.throws(() => http.get("http://127.0.0.1:9/"), /NETWORK BLOCKED/);
  assert.throws(() => dns.lookup("example.invalid", () => {}), /NETWORK BLOCKED/);
  assert.throws(() => fetch("http://127.0.0.1:9/"), /NETWORK BLOCKED/);

  // A plain child (as the tests start the server) inherits the preload.
  const r = spawnSync(process.execPath, ["-e", 'try { fetch("http://127.0.0.1:9/"); console.log("OPEN"); } catch (e) { console.log(e.message); }'], {
    encoding: "utf8",
    timeout: 20000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /NETWORK BLOCKED: fetch/);
});
