import type { ToolCallBlock } from "../types.ts";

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
