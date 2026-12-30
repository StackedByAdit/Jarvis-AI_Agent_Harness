import type { ToolCallBlock, ToolSpec } from "../types.ts";

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function toolCall(id: string, name: string, json: string): ToolCallBlock {
  if (typeof id !== "string" || !id.trim() || typeof name !== "string" || !name.trim()) {
    throw new Error("Incomplete tool call: missing ID or name.");
  }
  let args: unknown;
  try {
    args = JSON.parse(json);
  } catch {
    throw new Error(`Invalid JSON arguments for tool ${name}.`);
  }
  if (!isObject(args)) throw new Error(`Arguments for tool ${name} must be a JSON object.`);
  return { type: "toolCall", id, name, arguments: args };
}

export function validateArguments(tool: ToolSpec, args: Record<string, unknown>) {
  if (!isObject(args)) throw new Error("Tool arguments must be an object.");
  const { properties, required } = tool.parameters;
  if (!isObject(properties)) return;
  for (const key of Object.keys(args)) {
    if (!Object.hasOwn(properties, key)) throw new Error(`Unknown ${tool.name} argument: ${key}.`);
  }
  for (const [key, rule] of Object.entries(properties)) {
    const value = args[key];
    if (!Object.hasOwn(args, key) && !(Array.isArray(required) && required.includes(key))) continue;
    if (!isObject(rule)) continue;
    if ((rule.type === "integer" ? !Number.isSafeInteger(value) : typeof value !== rule.type) ||
        (typeof value === "string" && (!value || (!value.trim() && key !== "pattern") || value.includes("\0"))) ||
        (typeof value === "number" && (!Number.isFinite(value) ||
          (typeof rule.minimum === "number" && value < rule.minimum) ||
          (typeof rule.exclusiveMinimum === "number" && value <= rule.exclusiveMinimum) ||
          (typeof rule.maximum === "number" && value > rule.maximum))) ||
        (Array.isArray(rule.enum) && !rule.enum.includes(value))) {
      throw new Error(`Invalid or missing ${tool.name} argument: ${key}.`);
    }
  }
  if (tool.name === "grep" && typeof args.pattern === "string") new RegExp(args.pattern);
  if (tool.name === "find" && typeof args.regex === "string") new RegExp(args.regex);
  if (tool.name === "find" && !args.name && !args.glob && !args.regex) {
    throw new Error("Provide at least one of name, glob or regex.");
  }
  if (typeof args.startLine === "number" && typeof args.endLine === "number" && args.startLine > args.endLine) {
    throw new Error("startLine must not exceed endLine.");
  }
}
