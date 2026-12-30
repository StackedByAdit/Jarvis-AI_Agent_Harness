import type { Tool } from "../types.ts";
import { MAX_OUTPUT, readTextFile, resolveWorkspacePath, truncateLine } from "./fsutil.ts";

export const readTool: Tool = {
  name: "read",
  description: "Read a text file, optionally selecting an inclusive range of line numbers starting at 1.",
  parameters: {
    type: "object",
    properties: {
      path: {
        type: "string",
        description: "Path to the file, relative to the current folder",
      },
      startLine: { type: "integer", minimum: 1 },
      endLine: { type: "integer", minimum: 1 },
    },
    required: ["path"],
  },
  async execute(args) {
    const target = await resolveWorkspacePath(args.path);
    const { startLine = 1, endLine = Number.MAX_SAFE_INTEGER } = args;
    if (typeof startLine !== "number" || !Number.isSafeInteger(startLine) || startLine < 1 ||
        typeof endLine !== "number" || !Number.isSafeInteger(endLine) || endLine < startLine) {
      throw new Error("Use positive integer line numbers with startLine <= endLine.");
    }
    const text = await readTextFile(target);
    let start = 0;
    for (let line = 1; line < startLine; line++) {
      start = text.indexOf("\n", start) + 1;
      if (!start) return "";
    }
    let end = start;
    for (let line = startLine; line <= endLine && end < text.length; line++) {
      const newline = text.indexOf("\n", end);
      const next = newline < 0 ? text.length : newline + 1;
      if (next - start > MAX_OUTPUT) {
        if (end > start) return text.slice(start, end) + `[truncated: continue with startLine=${line}]`;
        return truncateLine(text.slice(start), MAX_OUTPUT) + `\n[line truncated: remainder skipped, next line startLine=${line + 1}]`;
      }
      end = next;
    }
    return text.slice(start, end);
  },
};
