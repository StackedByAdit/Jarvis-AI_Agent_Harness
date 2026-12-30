import type { Provider } from "../types.ts";
import { createAnthropic } from "./anthropic.ts";
import { createOpenAICompat } from "./openai-compat.ts";

const providers = {
  anthropic: createAnthropic,
  "anthropic-openai": (apiKey: string) =>
    createOpenAICompat(
      "anthropic-openai",
      "https://api.anthropic.com/v1/",
      apiKey,
      "claude-sonnet-5",
    ),
  groq: (apiKey: string) =>
    createOpenAICompat(
      "groq",
      "https://api.groq.com/openai/v1",
      apiKey,
      "qwen/qwen3.8-27b",
    ),
  openai: (apiKey: string) =>
    createOpenAICompat(
      "openai",
      "https://api.openai.com/v1",
      apiKey,
      "gpt-4o-mini",
    ),
};

export const providerNames = Object.keys(providers);

const keyNames: Record<keyof typeof providers, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  "anthropic-openai": "ANTHROPIC_API_KEY",
  groq: "GROQ_API_KEY",
  openai: "OPENAI_API_KEY",
};

export const providerKeyNames = Object.values(keyNames);

export function getProvider(name: string, readKey: (name: string) => string | undefined): Provider {
  if (!Object.hasOwn(providers, name)) {
    throw new Error(`Unknown provider "${name}". Choose ${providerNames.join(", ")}.`);
  }
  const provider = name as keyof typeof providers;
  const keyName = keyNames[provider];
  const key = process.env[keyName]?.trim() || readKey(keyName);
  if (!key) throw new Error(`Set ${keyName} to use ${provider}, or run mypi --remember-key-file <path> once.`);
  const client = providers[provider](key);
  return {
    ...client,
    async *stream(options) {
      try {
        yield* client.stream(options);
      } catch (error) {
        if (!(error instanceof Error)) throw new Error("Provider request failed.");
        if (provider === "anthropic" && !("status" in error) && error.cause instanceof TypeError) {
          throw new Error("Invalid anthropic stream: the SDK could not reconstruct the message. Please retry.");
        }
        const status = "status" in error ? error.status : undefined;
        if (status === 401) throw new Error(`401 Authentication failed. Check ${keyName}.`);
        let message = error.message;
        if ("error" in error && error.error) {
          let detail: unknown = error.error;
          if (detail && typeof detail === "object" && "error" in detail) detail = detail.error;
          const description = detail && typeof detail === "object" && "message" in detail && typeof detail.message === "string"
            ? detail.message : error.name;
          message = status ? `${status} ${description}` : description;
        }
        throw new Error(message.replaceAll(key, "[redacted]"));
      }
    },
  };
}
