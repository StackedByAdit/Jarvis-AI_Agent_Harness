import { stat } from "node:fs/promises";
import { basename } from "node:path";
import type { Tool } from "../types.ts";
import { globToRegExp, MAX_OUTPUT, readTextFile, resolveWorkspacePath, truncateLine, walk } from "./fsutil.ts";

const MAX_MATCHES = 500;
const MAX_LINE = 2000;

async function searchFile(
  absPath: string,
  relPath: string,
  re: RegExp,
  globRe: RegExp | undefined,
  maxMatches: number,
  results: { lines: string[]; size: number; binary: number; oversized: number; unreadable: number },
): Promise<boolean> {
  if (globRe && !globRe.test(relPath)) return false;

  let content: string;
  try {
    content = await readTextFile(absPath);
  } catch (error) {
    if (error instanceof RangeError) results.oversized++;
    else if (error instanceof TypeError) results.binary++;
    else results.unreadable++;
    return false;
  }

  let start = 0;
  for (let i = 1; start <= content.length; i++) {
    const end = content.indexOf("\n", start);
    const line = content.slice(start, end < 0 ? content.length : end).replace(/\r$/, "");
    start = end < 0 ? content.length + 1 : end + 1;
    if (re.test(line)) {
      if (results.lines.length >= maxMatches) {
        results.lines.push(`[truncated at ${maxMatches} matches]`);
        return true;
      }
      const match = `${relPath}:${i}:${truncateLine(line, MAX_LINE)}${line.length > MAX_LINE ? " [line truncated]" : ""}`;
      results.size += match.length + 1;
      if (results.size > MAX_OUTPUT) {
        results.lines.push("[truncated: output limit reached]");
        return true;
      }
      results.lines.push(match);
    }
  }
  return false;
}

export const grepTool: Tool = {
  name: "grep",
  description:
    "Search for a regex pattern inside files under a directory (recursively) or in a single file. Returns matching file:line:text, like grep -rn.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "Regex pattern to search for" },
      path: { type: "string", description: "Directory or file to search in, relative to the current folder (default '.')" },
      glob: { type: "string", description: "Only search files whose relative path matches this glob, e.g. '**/*.ts'" },
      ignoreCase: { type: "boolean", description: "Case-insensitive search (default false)" },
      maxMatches: { type: "integer", minimum: 1, description: `Max number of matches to return (default ${MAX_MATCHES})` },
    },
    required: ["pattern"],
  },
  async execute(args) {
    const root = await resolveWorkspacePath(args.path === undefined ? "." : args.path);
    if (typeof args.pattern !== "string") throw new Error("Expected a pattern string.");
    const ignoreCase = Boolean(args.ignoreCase);
    const maxMatches =
      typeof args.maxMatches === "number" && Number.isFinite(args.maxMatches) && args.maxMatches > 0
        ? Math.min(args.maxMatches, MAX_MATCHES)
        : MAX_MATCHES;
    const globRe = args.glob ? globToRegExp(String(args.glob)) : undefined;

    const re = new RegExp(args.pattern, ignoreCase ? "i" : "");

    const results = { lines: new Array<string>(), size: 0, binary: 0, oversized: 0, unreadable: 0 };
    const info = await stat(root);
    if (info.isFile()) {
      await searchFile(root, basename(root), re, globRe, maxMatches, results);
    } else if (info.isDirectory()) {
      for await (const entry of walk(root)) {
        if (entry.isDirectory) continue;
        const limitReached = await searchFile(entry.absPath, entry.relPath, re, globRe, maxMatches, results);
        if (limitReached) break;
      }
    }

    const { binary, oversized, unreadable } = results;
    if (binary || oversized || unreadable) {
      results.lines.push(`[skipped: ${binary} binary, ${oversized} oversized, ${unreadable} unreadable]`);
    }
    return results.lines.length === 0 ? "(no matches)" : results.lines.join("\n");
  },
};
