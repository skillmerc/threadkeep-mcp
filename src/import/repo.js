// The project folder of a session: its working folder walked up to the
// nearest folder holding .git, else the working folder itself. Only the
// folder name is stored; the full path is hashed into repo_id so two repos
// with the same name stay apart.

import { existsSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

export function repoOf(cwd, { exists = existsSync } = {}) {
  if (typeof cwd !== "string" || cwd.trim() === "") return { root: "", name: "", id: "" };
  const start = path.resolve(cwd);
  let dir = start;
  let root = start;
  for (;;) {
    if (exists(path.join(dir, ".git"))) {
      root = dir;
      break;
    }
    const up = path.dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  const name = path.basename(root) || root;
  const id = createHash("sha256").update(root, "utf8").digest("hex").slice(0, 12);
  return { root, name, id };
}
