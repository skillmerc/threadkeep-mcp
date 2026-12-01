#!/usr/bin/env node
import { guardStdout, log } from "../src/log.js";
guardStdout();

// "threadkeep-mcp import ..." runs the import command and never loads the
// server modules; the server never loads the import code.
if (process.argv[2] === "import") {
  const { runImport } = await import("../src/import/cli.js");
  try {
    process.exitCode = await runImport(process.argv.slice(3));
  } catch (e) {
    process.stderr.write(`threadkeep-mcp import: ${e && e.message ? e.message : e}\n`);
    process.exitCode = 1;
  }
} else {
  await runServer();
}

async function runServer() {
  const { parseArgs, UsageError, USAGE } = await import("../src/args.js");
  const { LibraryError } = await import("../src/library.js");
  const { MemoryStore } = await import("../src/store.js");
  const { createServer, serveStdio, VERSION } = await import("../src/server.js");

  async function main() {
    let args;
    try {
      args = parseArgs(process.argv.slice(2));
    } catch (e) {
      if (e instanceof UsageError) {
        log(e.message);
        process.stderr.write(USAGE + "\n");
        process.exit(2);
      }
      throw e;
    }
    // --help and --version print to stderr too: stdout is for JSON-RPC only.
    if (args.help) {
      process.stderr.write(USAGE + "\n");
      return;
    }
    if (args.version) {
      process.stderr.write(VERSION + "\n");
      return;
    }

    const store = new MemoryStore(args.dir, { warn: log });
    try {
      await store.open();
    } catch (e) {
      if (e instanceof LibraryError) {
        log(`refusing to start: ${e.message}`);
        process.exit(1);
      }
      throw e;
    }
    log(`serving ${store.size} chats from ${store.root} (${store.refusedCount} index entries refused)`);

    const server = createServer(store, { warn: log });
    await serveStdio(server);
    process.stdin.on("end", () => process.exit(0));
  }

  await main().catch((e) => {
    log(`fatal: ${e && e.stack ? e.stack : e}`);
    process.exit(1);
  });
}
