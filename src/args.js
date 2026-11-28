export const USAGE = `Usage: threadkeep-mcp --dir "<Threadkeep memory folder>"

Serves the chats in a Threadkeep memory folder to an AI app over MCP (stdio).
The folder must hold .threadkeep/index.json, written by the Threadkeep extension.

Options:
  --dir <folder>   the memory folder (required)
  --help           show this help
  --version        show the version`;

export class UsageError extends Error {}

export function parseArgs(argv) {
  const out = { dir: null, help: false, version: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--help" || a === "-h") out.help = true;
    else if (a === "--version" || a === "-v") out.version = true;
    else if (a === "--dir") {
      const v = argv[i + 1];
      if (v === undefined || v.startsWith("--")) throw new UsageError("--dir needs a folder path");
      out.dir = v;
      i++;
    } else if (a.startsWith("--dir=")) {
      out.dir = a.slice("--dir=".length);
    } else {
      throw new UsageError(`unknown argument: ${a}`);
    }
  }
  if (!out.help && !out.version) {
    if (out.dir === null) throw new UsageError("missing --dir <folder>");
    if (out.dir.trim() === "") throw new UsageError("--dir is empty");
  }
  return out;
}
