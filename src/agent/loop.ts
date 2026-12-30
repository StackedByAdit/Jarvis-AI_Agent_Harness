import { validateArguments } from "../providers/tool-call.ts";
import type {
  AssistantMessage,
  Message,
  Provider,
  Tool,
  ToolCallBlock,
  Usage,
} from "../types.ts";

export type AgentEvent =
  | { type: "text"; delta: string }
  | { type: "tool_start"; call: ToolCallBlock }
  | { type: "tool_end"; call: ToolCallBlock; result: string; isError: boolean }
  | { type: "turn_error"; usage: Usage }
  | { type: "turn_end"; message: AssistantMessage }
  | { type: "message"; message: Message };

export type AgentOptions = {
  provider: Provider;
  model: string;
  system?: string;
  tools: Tool[];
  messages: Message[];
  maxTurns?: number;
  onEvent: (event: AgentEvent) => void;
};

export async function runAgent(opts: AgentOptions): Promise<void> {
  const { provider, model, system, tools, messages, onEvent } = opts;
  const maxTurns = opts.maxTurns ?? 200;
  const push = (message: Message) => {
    messages.push(message);
    onEvent({ type: "message", message });
  };

  // Loop 1 — new model call in each iteration
  for (let turn = 1; turn <= maxTurns; ++turn) {
    let assistant: AssistantMessage | undefined;

    // Loop read the stream of this model call
    const usage: Usage = {};
    try {
      for await (const event of provider.stream({ messages, model, system, tools, usage })) {
        if (event.type === "text_delta") onEvent({ type: "text", delta: event.delta });
        else assistant = event.message;
      }
      if (!assistant) throw new Error("Incomplete response: stream ended early. Please retry.");
    } catch (error) {
      onEvent({ type: "turn_error", usage });
      throw error;
    }

    push(assistant);
    onEvent({ type: "turn_end", message: assistant });

    if (assistant.stopReason === "length") {
      throw new Error("Response truncated at the token limit. Try a narrower prompt.");
    }
    const calls = assistant.content.filter((block) => block.type === "toolCall");
    const hasText = assistant.content.some((block) => block.type === "text" && block.text.trim());
    if (assistant.stopReason === "stop" && !calls.length && hasText) return;
    if (assistant.stopReason !== "toolUse" || !calls.length) {
      throw new Error("Empty or incomplete response. Please retry.");
    }

    if (new Set(calls.map(call => call.id)).size !== calls.length) throw new Error("Duplicate tool call ID.");
    // Loop 3 — execute the tool calls of completed assistant message
    for (const call of calls) {
      let result: string;
      let isError = false;

      try {
        const tool = tools.find((t) => t.name === call.name);
        if (!tool) throw new Error(`unknown tool name ${call.name}`);
        validateArguments(tool, call.arguments);
        onEvent({ type: "tool_start", call });
        result = await tool.execute(call.arguments);
      } catch (e) {
        if (e instanceof Error && e.name === "AbortError") throw e;
        const message = e instanceof Error ? e.message : String(e);
        result = "Error " + message.replaceAll(process.cwd(), ".");
        isError = true;
      }

      onEvent({ type: "tool_end", call, result, isError });
      push({
        role: "toolResult",
        toolCallId: call.id,
        toolName: call.name,
        content: result,
        isError,
      });
    }
  }

  throw new Error(`stopped after ${maxTurns}`);
}
