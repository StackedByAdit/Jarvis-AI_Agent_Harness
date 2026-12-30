import type { Tool } from "../types.ts";
import { assertDirectory, globToRegExp, listingPage, resolveWorkspacePath, walk } from "./fsutil.ts";

const LIMIT = 2000;

export const findTool: Tool = {
  name: "find",
  description:
    "Find files/directories by name, matching a substring, glob pattern (e.g. '**/*.test.ts') or regex, recursively under a path.",
  parameters: {
    type: "object",
    properties: {
      offset: { type: "integer", minimum: 0, description: "Number of matching entries to skip" },
      name: { type: "string", description: "Substring to match against file/directory names" },
      glob: { type: "string", description: "Glob pattern to match against the relative path, e.g. '**/*.ts'" },
      regex: { type: "string", description: "Regex to match against the relative path" },
      path: { type: "string", description: "Directory to search under, relative to the current folder (default '.')" },
      type: { type: "string", enum: ["file", "dir"], description: "Filter by 'file' or 'dir' (default: both)" },
      includeHidden: { type: "boolean", description: "Include dotfiles/dot-directories (default false)" },
    },
  },
  async execute(args) {
    const root = await resolveWorkspacePath(args.path === undefined ? "." : args.path);
    const name = args.name ? String(args.name) : undefined;
    const globPattern = args.glob ? String(args.glob) : undefined;
    const regexPattern = args.regex ? String(args.regex) : undefined;
    const typeFilter = args.type ? String(args.type) : undefined;
    const includeHidden = Boolean(args.includeHidden);

    if (!name && !globPattern && !regexPattern) {
      throw new Error("Provide at least one of name, glob or regex.");
    }

    await assertDirectory(root);

    const globRe = globPattern ? globToRegExp(globPattern) : undefined;
    const regexRe = regexPattern ? new RegExp(regexPattern) : undefined;

    const page = listingPage(args.offset, LIMIT);
    for await (const entry of walk(root, { includeHidden })) {
      if (typeFilter === "file" && entry.isDirectory) continue;
      if (typeFilter === "dir" && !entry.isDirectory) continue;

      const baseName = entry.relPath.split("/").pop() ?? entry.relPath;
      if (name && !baseName.toLowerCase().includes(name.toLowerCase())) continue;
      if (globRe && !globRe.test(entry.relPath)) continue;
      if (regexRe && !regexRe.test(entry.relPath)) continue;

      if (!page.add(entry.isDirectory ? `${entry.relPath}/` : entry.relPath)) break;
    }

    return page.lines.length === 0 ? "(no matches)" : page.lines.join("\n");
  },
};
