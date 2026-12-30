import OpenAI from "openai";
import { toolCall } from "./tool-call.ts";
import type {
  ContentBlock,
  Message,
  Provider,
  StopReason,
  TextBlock,
  ToolCallBlock,
} from "../types.ts";

function toOpenAI(messages: Message[]): OpenAI.ChatCompletionMessageParam[] {
    return messages.map((m) => {
        if (m.role === "user") return { role: "user", content: m.content };
        if (m.role === "toolResult") {
            return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
        }
        const text = m.content
            .filter((b): b is TextBlock => b.type === "text")
            .map((b) => b.text)
            .join("");
        const toolCalls = m.content
            .filter((b): b is ToolCallBlock => b.type === "toolCall")
            .map((b) => ({
                id: b.id,
                type: "function" as const,
                function: { name: b.name, arguments: JSON.stringify(b.arguments) },
            }));
        return {
            role: "assistant",
            content: text || (toolCalls.length ? null : ""),
            ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
        };
    });
}

export function createOpenAICompat(name:string, baseURL: string, apiKey:string, defaultModel:string):Provider {
    if (!apiKey) {
        throw new Error(`Missing API key for provider "${name}"`);
    }
    const client = new OpenAI({
        baseURL, apiKey,
        // The SDK accepts clean EOF even when the SSE completion marker is missing.
        async fetch(url, init) {
            const response = await fetch(url, init);
            if (!response.ok || !response.body) return response;
            let tail = "";
            const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
                transform(chunk, controller) {
                    tail = (tail + Buffer.from(chunk.subarray(-64)).toString("latin1")).slice(-64);
                    controller.enqueue(chunk);
                },
                flush() {
                    if (!/(?:^|[\r\n])data: ?\[DONE\]\r?\n\r?\n\s*$/.test(tail)) {
                        throw new Error("Incomplete response: missing stream completion marker. Please retry.");
                    }
                },
            }));
            return new Response(body, response);
        },
    });
    return {
        name,
        defaultModel,
        async *stream({ messages, model, system, tools = [], usage = {} }) {
            const chat: OpenAI.ChatCompletionMessageParam[] = toOpenAI(messages);
            const stream = await client.chat.completions.create({
                model,
                stream: true,
                reasoning_effort: name === "openai" && model === "gpt-6-luna" ? "none" : undefined,
                stream_options: { include_usage: true }, // usage comes in the last chunk
                tools: tools.length
                    ? tools.map((t) => ({
                          type: "function" as const,
                          function: { name: t.name, description: t.description, parameters: t.parameters },
                      }))
                    : undefined,
                messages: system
                    ? [{ role: "system", content: system }, ...chat]
                    : chat,
            });
            let text = "";
            const calls: { id: string; name: string; args: string }[] = []; // slot = tool_calls[].index
            let stopReason: StopReason | undefined;
            for await (const chunk of stream) {
                if (!Array.isArray(chunk?.choices)) throw new Error("Invalid provider stream: expected choices.");
                const choice = chunk.choices[0];
                if (choice && stopReason) throw new Error("Unexpected data after the response finished.");
                if (choice?.delta?.content) {
                    text += choice.delta.content;
                    yield { type: "text_delta", delta: choice.delta.content };
                }
                for (const tc of choice?.delta?.tool_calls ?? []) {
                    if (!Number.isSafeInteger(tc.index) || tc.index < 0) throw new Error("Invalid tool call index.");
                    // the first piece of a call brings id + name, later pieces only bring more arguments
                    calls[tc.index] ??= {
                        id: tc.id ?? "",
                        name: tc.function?.name ?? "",
                        args: "",
                    };
                    const fragment = tc.function?.arguments;
                    if (fragment != null && typeof fragment !== "string") throw new Error("Invalid tool argument fragment.");
                    calls[tc.index].args += fragment ?? "";
                }
                if (choice?.finish_reason === "tool_calls") stopReason = "toolUse";
                else if (choice?.finish_reason === "length") stopReason = "length";
                else if (choice?.finish_reason === "stop") stopReason = "stop";
                else if (choice?.finish_reason) throw new Error(`Response stopped: ${choice.finish_reason}.`);
                const groq = "x_groq" in chunk ? chunk.x_groq : undefined;
                const counts = chunk.usage ?? (groq && typeof groq === "object" && "usage" in groq ? groq.usage : undefined);
                if (counts && typeof counts === "object") {
                    if ("prompt_tokens" in counts && typeof counts.prompt_tokens === "number") usage.input = counts.prompt_tokens;
                    if ("completion_tokens" in counts && typeof counts.completion_tokens === "number") usage.output = counts.completion_tokens;
                }
            }
            if (!stopReason || stream.controller.signal.aborted) throw new Error("Incomplete response: stream ended early. Please retry.");
            const content: ContentBlock[] = text ? [{ type: "text", text }] : [];
            if (stopReason === "toolUse") {
                for (const c of calls) {
                    if (!c) throw new Error("Incomplete tool call sequence.");
                    content.push(toolCall(c.id, c.name, c.args));
                }
            } else if (stopReason === "stop" && calls.length) {
                throw new Error("Incomplete tool calls at end of response.");
            }
            yield {
                type: "done",
                message: {
                    role: "assistant",
                    content,
                    usage,
                    stopReason,
                },
            };
        },
    };
}
