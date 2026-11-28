// Everything human-readable goes to stderr. stdout belongs to JSON-RPC only:
// the MCP stdio transport says "The server MUST NOT write anything to its
// stdout that is not a valid MCP message."

export function log(message) {
  process.stderr.write(`threadkeep-mcp: ${message}\n`);
}

// Route console.log/info/debug/warn/error to stderr so that a stray
// console call (ours or a dependency's) can never corrupt the JSON-RPC
// stream. Called once, before anything else runs.
export function guardStdout() {
  const toStderr = (...args) => {
    process.stderr.write(args.map(String).join(" ") + "\n");
  };
  for (const name of ["log", "info", "debug", "warn", "error", "trace"]) {
    console[name] = toStderr;
  }
}
