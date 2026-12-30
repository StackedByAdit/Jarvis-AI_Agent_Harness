import { isUtf8 } from "node:buffer";
import { open, readdir, realpath, stat } from "node:fs/promises";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export const DEFAULT_IGNORES = [".git", "node_modules", "dist", "build", ".next", "coverage"];

const PRIVATE_NAMES = new Set([
  ".git", ".ssh", ".aws", ".azure", ".kube", ".gnupg", ".docker", ".npmrc", ".netrc", "_netrc",
  ".pypirc", ".git-credentials", ".gitconfig", ".pgpass", ".boto", "kubeconfig", "auth.json",
  "credentials", "credentials.json", "application_default_credentials.json", "credentials.db", "access_tokens.db",
]);

function isPrivateName(name: string): boolean {
  return PRIVATE_NAMES.has(name.toLowerCase()) || /^\.env(?:$|\.)/i.test(name)
    || /^id_(rsa|dsa|ecdsa|ed25519)(?:_sk)?$/i.test(name)
    || /(?:^|[-_.])(private|privkey|private[-_]?key|key|id_rsa)\.pem$/i.test(name)
    || /\.(key|p12|pfx|ppk)$/i.test(name)
    || /^(service[-_]?account(?:[-_]?key)?|client_secret(?:_[\w-]+)?)\.json$/i.test(name);
}

function assertWorkspacePath(root: string, target: string): void {
  const path = relative(root, target);
  const parts = path.split(sep);
  if (isAbsolute(path) || parts[0] === ".." || parts.some(isPrivateName)) {
    throw new Error("File tools can only access the current project, excluding .env files, .git and sensitive paths.");
  }
}

export async function resolveWorkspacePath(path: unknown): Promise<string> {
  if (typeof path !== "string" || !path.trim()) throw new Error("Expected a non-empty path.");
  const cwd = process.cwd();
  const target = resolve(cwd, path);
  assertWorkspacePath(cwd, target);
  const [root, resolved] = await Promise.all([realpath(cwd), realpath(target)]);
  assertWorkspacePath(root, resolved);
  return resolved;
}

/** Convert a glob pattern (`*`, `?`, `**`) into a RegExp matching forward-slash relative paths. */
export function globToRegExp(pattern: string): RegExp {
  const normalized = pattern.replaceAll("\\", "/");
  let out = "";
  for (let i = 0; i < normalized.length; i++) {
    const c = normalized[i];
    if (c === "*") {
      if (normalized[i + 1] === "*") {
        // "**" matches across path segments (including zero directories when followed by "/")
        i++;
        if (normalized[i + 1] === "/") {
          i++;
          out += "(?:.*/)?";
        } else out += ".*";
      } else {
        out += "[^/]*";
      }
    } else if (c === "?") {
      out += "[^/]";
    } else if (".+^${}()|[]\\".includes(c)) {
      out += "\\" + c;
    } else {
      out += c;
    }
  }
  return new RegExp(`^${out}$`);
}

export const MAX_OUTPUT = 50 * 1024;
const MAX_FILE_BYTES = 5 * 1024 * 1024;

export async function readTextFile(path: string): Promise<string> {
  const info = await stat(path);
  if (!info.isFile()) throw new Error("Read requires a regular file.");
  if (info.size > MAX_FILE_BYTES) throw new RangeError("File exceeds the 5 MiB limit.");
  const file = await open(path, "r");
  try {
    const buf = Buffer.alloc(info.size);
    const { bytesRead } = await file.read(buf);
    if (bytesRead !== info.size) throw new Error("Incomplete file read. Please retry.");
    if (buf.includes(0) || !isUtf8(buf)) throw new TypeError("Cannot read binary or non-UTF-8 files.");
    return buf.toString("utf8");
  } finally {
    await file.close();
  }
}

export function truncateLine(line: string, limit: number) {
  return line.slice(0, limit).replace(/[\uD800-\uDBFF]$/, "");
}

export function listingPage(offset: unknown, limit: number) {
  const skip = typeof offset === "number" ? offset : 0;
  const lines: string[] = [];
  let seen = 0;
  let size = 0;
  return {
    lines,
    add(line: string) {
      if (seen++ < skip) return true;
      size += line.length + 1;
      if (lines.length >= limit || size > MAX_OUTPUT) {
        lines.push(`[truncated: continue with offset=${skip + lines.length}]`);
        return false;
      }
      lines.push(line);
      return true;
    },
  };
}

export type WalkEntry = {
  absPath: string;
  relPath: string;
  isDirectory: boolean;
};

export type WalkOptions = {
  maxDepth?: number;
  includeHidden?: boolean;
  ignores?: string[];
};

/** Ensure a target path exists and is a directory before walking it. */
export async function assertDirectory(root: string): Promise<void> {
  const info = await stat(root);
  if (!info.isDirectory()) {
    throw new Error(`Not a directory: ${relative(process.cwd(), root) || "."}`);
  }
}

/** Recursively walk a directory tree depth-first, skipping ignored entries. */
export async function* walk(root: string, opts: WalkOptions = {}): AsyncGenerator<WalkEntry> {
  const ignores = opts.ignores ?? DEFAULT_IGNORES;
  const maxDepth = opts.maxDepth ?? Infinity;
  const includeHidden = opts.includeHidden ?? false;

  async function* recurse(dir: string, depth: number): AsyncGenerator<WalkEntry> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      throw new Error("Incomplete search: could not list a project directory.");
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (ignores.includes(entry.name) || isPrivateName(entry.name)) continue;
      if (!entry.isDirectory() && !entry.isFile()) continue;
      if (!includeHidden && entry.name.startsWith(".")) continue;

      const absPath = join(dir, entry.name);
      const relPath = relative(root, absPath).split(sep).join("/");
      const isDirectory = entry.isDirectory();
      yield { absPath, relPath, isDirectory };
      if (isDirectory && depth < maxDepth) {
        yield* recurse(absPath, depth + 1);
      }
    }
  }

  yield* recurse(root, 1);
}
