import Anthropic from "@anthropic-ai/sdk";
import { toolCall } from "./tool-call.ts";
import type { ContentBlock, Message, Provider } from "../types.ts";

const nativeHistory = new WeakMap<ContentBlock[], Anthropic.ContentBlockParam[]>();

function toAnthropic(messages: Message[]): Anthropic.MessageParam[] {
  const result: Anthropic.MessageParam[] = [];
  for (const m of messages) {
    if (m.role === "user") {
      result.push({ role: "user", content: m.content });
      continue;
    }
    if (m.role === "assistant") {
      result.push({
        role: "assistant",
        content: nativeHistory.get(m.content) ?? m.content.map((b) =>
          b.type === "text"
            ? { type: "text", text: b.text }
            : { type: "tool_use", id: b.id, name: b.name, input: b.arguments },
        ),
      });
      continue;
    }
    const block: Anthropic.ToolResultBlockParam = {
      type: "tool_result",
      tool_use_id: m.toolCallId,
      content: m.content,
      is_error: m.isError,
    };
    const last = result.at(-1);
    if (last?.role === "user" && Array.isArray(last.content)) last.content.push(block);
    else result.push({ role: "user", content: [block] });
  }
  return result;
}

export function createAnthropic(apiKey: string): Provider {
  const client = new Anthropic({ apiKey });
  return {
    name: "anthropic",
    defaultModel: "claude-sonnet-5",
    async *stream({ messages, model, system, tools = [], usage = {} }) {
      const stream = client.messages.stream({
        model,
        max_tokens: 4096,
        system,
        messages: toAnthropic(messages),
        tools: tools.map((t) => ({
          name: t.name,
          description: t.description,
          input_schema: t.parameters as Anthropic.Tool.InputSchema,
        })),
      });
      // The SDK accepts partial JSON, so validate the original deltas before execution.
      const inputs: string[] = [];
      let base: number | undefined;
      let created = 0;
      let cached = 0;
      for await (const event of stream) {
        if (event.type === "message_start" || event.type === "message_delta") {
          const counts = event.type === "message_start" ? event.message.usage : event.usage;
          base = counts?.input_tokens ?? base;
          created = counts?.cache_creation_input_tokens ?? created;
          cached = counts?.cache_read_input_tokens ?? cached;
          if (base != null && [base, created, cached].every(n => Number.isSafeInteger(n) && n >= 0)) {
            usage.input = base + created + cached;
          } else usage.input = undefined;
          if (event.type === "message_delta") usage.output = counts?.output_tokens;
        } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          yield { type: "text_delta", delta: event.delta.text };
        } else if (event.type === "content_block_delta" && event.delta.type === "input_json_delta") {
          inputs[event.index] = (inputs[event.index] ?? "") + event.delta.partial_json;
        }
      }
      const final = await stream.finalMessage();
      const reason = final.stop_reason;
      if (reason !== "tool_use" && reason !== "max_tokens" && reason !== "end_turn" && reason !== "stop_sequence") {
        throw new Error(`Incomplete response: ${reason ?? "missing stop reason"}. Please retry.`);
      }
      const content = final.content.flatMap<ContentBlock>((block, index) => {
        if (block.type === "text") return [{ type: "text", text: block.text }];
        if (block.type === "tool_use" && reason !== "max_tokens") {
          if (reason !== "tool_use") throw new Error("Incomplete tool calls at end of response.");
          return [toolCall(block.id, block.name, inputs[index] ?? JSON.stringify(block.input))];
        }
        return [];
      });
      nativeHistory.set(content, final.content);
      yield {
        type: "done",
        message: {
          role: "assistant",
          content,
          usage,
          stopReason: reason === "tool_use" ? "toolUse" : reason === "max_tokens" ? "length" : "stop",
        },
      };
    },
  };
}
