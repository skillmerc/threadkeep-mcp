// A Node fs-backed stand-in for the browser's FileSystemDirectoryHandle, just the part
// the extension's src/memory/sync.js uses (see its header, "THE HANDLE"):
//   dir.getDirectoryHandle(name, { create })  dir.getFileHandle(name, { create })  dir.removeEntry(name)
//   file.getFile() -> { arrayBuffer() }        file.createWritable() -> { write(bytes), close(), abort() }
// It behaves like Chrome where sync.js depends on it: a missing entry throws NotFoundError, a
// file where a folder is wanted (or the other way round) throws TypeMismatchError, bad names
// throw TypeError, and createWritable writes to a side file that replaces the real one only on
// close(), so an aborted write leaves the old bytes. Used by test/contract.test.mjs (task 1954).
import fs from "node:fs";
import path from "node:path";

const domError = (name, msg) => Object.assign(new Error(`${name}: ${msg}`), { name });

function checkName(name) {
  if (typeof name !== "string" || !name || name === "." || name === ".." || name.includes("/") || name.includes("\\") || name.includes("\0")) {
    throw new TypeError(`bad name ${JSON.stringify(name)}`);
  }
}

function kindOf(p) {
  try {
    const st = fs.lstatSync(p);
    return st.isDirectory() ? "directory" : "file";
  } catch (e) {
    if (e.code === "ENOENT") return null;
    throw e;
  }
}

let sideFiles = 0;

class FsFileHandle {
  constructor(p, name) { this.kind = "file"; this.name = name; this.path = p; }
  async getFile() {
    const p = this.path;
    if (kindOf(p) !== "file") throw domError("NotFoundError", p);
    const bytes = fs.readFileSync(p);
    return { size: bytes.length, arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) };
  }
  async createWritable() {
    const p = this.path;
    const side = path.join(path.dirname(p), `.${path.basename(p)}.crswap-${process.pid}-${++sideFiles}`);
    const chunks = [];
    let done = false;
    return {
      write: async (data) => {
        if (done) throw domError("InvalidStateError", "writer closed");
        if (typeof data === "string") chunks.push(Buffer.from(data, "utf8"));
        else if (data instanceof ArrayBuffer) chunks.push(Buffer.from(data));
        else if (ArrayBuffer.isView(data)) chunks.push(Buffer.from(data.buffer, data.byteOffset, data.byteLength));
        else throw new TypeError("write takes a string, ArrayBuffer or typed array");
      },
      close: async () => {
        if (done) throw domError("InvalidStateError", "writer closed");
        done = true;
        fs.writeFileSync(side, Buffer.concat(chunks));
        fs.renameSync(side, p);
      },
      abort: async () => {
        done = true;
        fs.rmSync(side, { force: true });
      },
    };
  }
}

export class FsDirHandle {
  constructor(p, name = path.basename(p)) { this.kind = "directory"; this.name = name; this.path = p; }
  async getDirectoryHandle(name, { create = false } = {}) {
    checkName(name);
    const p = path.join(this.path, name);
    const k = kindOf(p);
    if (k === "file") throw domError("TypeMismatchError", p);
    if (!k) {
      if (!create) throw domError("NotFoundError", p);
      fs.mkdirSync(p);
    }
    return new FsDirHandle(p, name);
  }
  async getFileHandle(name, { create = false } = {}) {
    checkName(name);
    const p = path.join(this.path, name);
    const k = kindOf(p);
    if (k === "directory") throw domError("TypeMismatchError", p);
    if (!k) {
      if (!create) throw domError("NotFoundError", p);
      fs.writeFileSync(p, "");
    }
    return new FsFileHandle(p, name);
  }
  async removeEntry(name, { recursive = false } = {}) {
    checkName(name);
    const p = path.join(this.path, name);
    const k = kindOf(p);
    if (!k) throw domError("NotFoundError", p);
    if (k === "directory") {
      if (!recursive && fs.readdirSync(p).length) throw domError("InvalidModificationError", `${p} is not empty`);
      fs.rmSync(p, { recursive: true });
    } else fs.unlinkSync(p);
  }
}
