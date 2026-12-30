import { readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { parseArgs } from "node:util";
import type { Usage } from "./types.ts";
import { runAgent } from "./agent/loop.ts";
import { forgetKeyFile, readKeys, readRememberedKey, rememberKeyFile } from "./credentials.ts";
import { getProvider, providerKeyNames, providerNames } from "./providers/index.ts";
import { bashTool } from "./tools/bash.ts";
import { tools } from "./tools/index.ts";

const usage = `Jarvis — terminal AI assistant

Usage: mypi -p <prompt> [options] (alias: jarvis)

  -p, --prompt <text>     Ask one question about the current project
      --provider <name>  ${providerNames.join(", ")} (default: groq)
      --model <id>       Override the provider\'s default model
      --key-file <path>  Load API keys for this run
      --remember-key-file <path>  Use this key file for future runs
      --forget-key-file  Stop using the remembered key file
      --max-turns <n>    Model turns including final answer (default: 25)
      --allow-shell      Require an interactive terminal, still approve each command
      --yolo             Run all Bash commands without prompting for this run (interactive only)
      --no-shell         Use read-only tools even in an interactive terminal
  -h, --help             Show this help
  -v, --version          Show the installed version`;

async function approveShellCommand(args: Record<string, unknown>, yolo = false): Promise<string> {
  if (typeof args.command !== "string" || !args.command.trim()) {
    throw new Error("A non-empty Bash command is required.");
  }
  const command = JSON.stringify(args.command).replace(/[\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g, (char) =>
    "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"));
  if (yolo) {
    console.error("Bash command (quoted): " + command);
    return bashTool.execute(args);
  }
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  const controller = new AbortController();
  prompt.once("close", () => controller.abort());
  let cancelled = false;
  prompt.once("SIGINT", () => {
    cancelled = true;
    prompt.close();
  });
  let answer: string;
  try {
    answer = await prompt.question(
      "\nBash command (quoted): " + command + "\nType yes to run it in the current folder: ",
      { signal: controller.signal },
    );
  } catch (error) {
    if (cancelled) throw new DOMException("Shell approval cancelled.", "AbortError");
    if (!controller.signal.aborted) throw error;
    throw new Error("Shell command declined.");
  } finally {
    prompt.close();
    process.stdin.pause();
  }
  if (answer.trim().toLowerCase() !== "yes") throw new Error("Shell command declined.");
  return bashTool.execute(args);
}

async function main() {
  const { values } = parseArgs({
    options: {
      prompt: { type: "string", short: "p" },
      provider: { type: "string", default: "groq" },
      model: { type: "string" },
      "max-turns": { type: "string" },
      "key-file": { type: "string" },
      "remember-key-file": { type: "string" },
      "forget-key-file": { type: "boolean" },
      "allow-shell": { type: "boolean" },
      yolo: { type: "boolean" },
      "no-shell": { type: "boolean" },
      help: { type: "boolean", short: "h" },
      version: { type: "boolean", short: "v" },
    },
  });

  if (values.help) {
    console.log(usage);
    return;
  }
  if (values.version) {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
    console.log(pkg.version);
    return;
  }
  const remember = values["remember-key-file"];
  const forget = values["forget-key-file"];
  if (remember !== undefined || forget) {
    if (values["key-file"] !== undefined || values.prompt !== undefined || (remember !== undefined && forget)) {
      throw new Error("Run key-file setup separately from other key-file options and prompts.");
    }
    if (remember !== undefined) {
      rememberKeyFile(remember, providerKeyNames);
      console.log("Key file remembered. Run mypi -p \"your prompt\" to start.");
    } else {
      forgetKeyFile();
      console.log("Key file forgotten.");
    }
    return;
  }
  if (!values.prompt?.trim()) throw new Error("Pass a prompt with -p. See mypi --help for examples and options.");
  const limit = values["max-turns"];
  const maxTurns = limit === undefined ? undefined : Number(limit);
  if (limit !== undefined && (!/^\d+$/.test(limit) || !Number.isSafeInteger(maxTurns) || !maxTurns)) {
    throw new Error("--max-turns must be a positive safe integer.");
  }
  const interactive = process.stdin.isTTY && process.stderr.isTTY;
  if (values.yolo && (values["no-shell"] || values["allow-shell"])) {
    throw new Error("--yolo cannot be combined with --no-shell or --allow-shell.");
  }
  if (values.yolo && !interactive) throw new Error("--yolo requires an interactive terminal.");
  if (values["allow-shell"] && !interactive) {
    throw new Error("--allow-shell requires an interactive terminal for command approval.");
  }
  const shellEnabled = interactive && !values["no-shell"];

  const keyFile = values["key-file"];
  const provider = getProvider(
    values.provider,
    keyFile === undefined ? readRememberedKey : (name) => readKeys(keyFile)[name]?.trim(),
  );
  const model = values.model ?? provider.defaultModel;
  if (values.yolo) console.error("Warning: --yolo runs all Bash commands without approval for this run.");
  const shellCapability = shellEnabled
    ? "Bash is enabled in this session. You can propose commands that modify files. Pass the Bash source in the bash tool's command field. " +
      (values.yolo ? "Commands run automatically without asking for approval." : "Each command runs only after the user approves it.")
    : 'This session has read-only file tools. Jarvis can modify files through Bash in an interactive terminal if started without --no-shell. Each command requires approval.';
  const system = [
    "You are Jarvis, a terminal AI assistant. Your executable is mypi (spelled m-y-p-i), also available as jarvis.",
    "Answer capability questions from this session context without inspecting files. Describe Jarvis using only the tools and commands stated here.",
    shellCapability,
  ].join("\n");
  let printedText = false;
  const totals: Usage = {};
  let partial = false;
  await runAgent({
    provider,
    model,
    maxTurns,
    system,
    tools: shellEnabled ? [...tools, { ...bashTool, execute: args => approveShellCommand(args, values.yolo) }] : tools,
    messages: [{ role: "user", content: values.prompt }],
    onEvent(event) {
      if (event.type === "text") {
        process.stdout.write(event.delta);
        printedText = true;
      } else if (event.type === "tool_start") {
        console.error(`\nRunning ${event.call.name}`);
      } else if (event.type === "tool_end" && event.isError) {
        console.error(event.result);
      } else if (event.type === "turn_end" || event.type === "turn_error") {
        const { usage, stopReason } = event.type === "turn_end" ? event.message : { usage: event.usage, stopReason: "failed" };
        partial ||= event.type === "turn_error";
        for (const key of ["input", "output"] as const) {
          const count = usage[key];
          if (typeof count === "number" && Number.isSafeInteger(count) && count >= 0) {
            totals[key] = (totals[key] ?? 0) + count;
          } else partial = true;
        }
        const counts = `${totals.input ?? "unknown"} input, ${totals.output ?? "unknown"} output tokens`;
        console.error(`\n${provider.name} / ${model} · total: ${counts}${partial ? " (partial)" : ""} · ${stopReason}`);
      }
    },
  });
  if (printedText) process.stdout.write("\n");
}

try {
  await main();
} catch (error) {
  console.error(`mypi: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
}
