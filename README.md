# Jarvis

![Jarvis Code cover showing a terminal session exploring a codebase](docs/images/project-jarvis.webp)

Jarvis is a terminal AI assistant for exploring codebases. Run `mypi` from a project folder, ask a question in plain English, and follow the streamed answer as Jarvis finds files, reads code, and searches for relevant references. Jarvis supports Groq, OpenAI, and Anthropic through your own API key.

## Install

You need [Node.js 22 or newer](https://nodejs.org/en/download), npm, Git, and a provider API key. Use a supported Node.js LTS release. These instructions cover the local `1.1.0-rc.1` candidate. Use a reviewed checkout containing that version or its tarball. The [main branch](https://github.com/StackedByAdit/Jarvis-AI_Agent_Harness) still contains 1.0.1 until this change is merged.

```sh
npm ci
npm pack
npm install -g ./stackedbyadit-jarvis-cli-1.1.0-rc.1.tgz
mypi --version
mypi --help
```

Both `jarvis` and `mypi` run the same CLI. If you already have the `.tgz` package, start at the global install command and use the filename you received. To update a source install, check out the intended release revision and repeat the `npm ci`, `npm pack`, and global install steps. To remove Jarvis, run `npm uninstall -g @stackedbyadit/jarvis-cli`.

## Set up a provider

Set the key for the provider you want to use. Groq is the default. Each request uses the API account tied to your key, including its model access, quotas, and charges.

| `--provider` | API key variable | Default model |
| --- | --- | --- |
| `groq` | `GROQ_API_KEY` | `qwen/qwen3.8-27b` |
| `openai` | `OPENAI_API_KEY` | `gpt-6-luna` |
| `anthropic` | `ANTHROPIC_API_KEY` | `claude-sonnet-5` |
| `anthropic-openai` | `ANTHROPIC_API_KEY` | `claude-sonnet-5` |

Provider tests use simulated streams. Verify live access before relying on a route. Groq lists the Qwen default as preview. OpenAI Luna uses `reasoning_effort=none` for Chat Completions tools. The Anthropic OpenAI-compatible route is experimental.

Get a key from the [Groq console](https://console.groq.com/keys), [OpenAI platform](https://platform.openai.com/api-keys), or [Claude Console](https://platform.claude.com/settings/keys). For Claude, start with `anthropic`, which uses the native Messages API. `anthropic-openai` uses Anthropic’s OpenAI-compatible endpoint.

### macOS and Linux

```sh
export GROQ_API_KEY='your-key-here'
cd /path/to/your/project
mypi -p "Explain how this project starts"
```

### Windows PowerShell

```powershell
$env:GROQ_API_KEY = 'your-key-here'
Set-Location C:\path\to\your\project
mypi -p "Explain how this project starts"
```

### Set up a key file once

Create a file named `.env` outside the projects you ask Jarvis to inspect. Use the same `NAME=value` format for any of the supported provider keys.

```dotenv
GROQ_API_KEY=your-key-here
```

Run these commands once with the path to your file:

```sh
mypi --remember-key-file /path/to/.env
mypi -p "Explain how this project starts"
```

Jarvis remembers the absolute path in your user configuration and reads the file on future runs, including from other folders and new terminals. It stores only the path. Run the setup command again if you move the file, or run `mypi --forget-key-file` to remove the saved path without deleting the file.

Use `mypi --key-file /path/to/.env -p "Explain how this project starts"` to choose a different file for one run. Keys set in the terminal take precedence. Keep key files out of Git.

## What you can do

| Capability | What Jarvis can do |
| --- | --- |
| Explore a project | List directory contents and find files or folders by name, glob, or regular expression. |
| Read and search code | Open text files and search their contents with a regular expression. Search results include file names and line numbers. |
| Inspect files | Check the type, size, timestamps, and permissions of a file or directory. |
| Run Bash on request | Propose terminal commands in an interactive terminal. Each command needs your approval by default. |
| Follow the work | Read the streamed answer on standard output. Tool activity and token usage appear on standard error. |

Each invocation starts a fresh session. Use `--model` to select another tool-capable model. `--max-turns` counts model turns including the final answer (default 25, positive safe integers only). At 1, Jarvis can answer directly. If the last turn requests tools, Jarvis exits 1 before starting that batch. Earlier commands may already have run. Three consecutive identical batches with identical results stop the run.

A turn can include multiple tools and SDK retries. The limit does not cap requests, context size or spending. Cumulative token counts on stderr use reported usage, including cached inputs. Missing data produces unknown or partial totals. Exit 0 means the conversation finished. Check stderr for tool failures even on success. Streamed output can be partial on failure.

```sh
mypi -p "Find where the API routes are registered and show the relevant files"
mypi --provider openai --model gpt-6-luna -p "Which tests cover the login flow?"
mypi --provider anthropic -p "Walk me through the data flow from request to response"
```

## Shell commands and project data

Use `mypi --yolo -p "Run the tests and fix failures"` to allow every Bash command for one run without prompts. Jarvis logs commands to stderr. **Use only with trusted projects and prompts.** Commands can change files outside the project and access the network. This mode requires an interactive terminal and cannot be combined with `--no-shell` or `--allow-shell`.

Run Jarvis from the project folder you want it to inspect. Its built-in file tools are read-only. They check that resolved paths stay inside that folder and skip `.git` and `.env` files, including `.env.*`. Common credential paths such as `.ssh`, `.aws`, `.npmrc`, private key names and `credentials.json` are excluded even with `includeHidden`. These name checks cannot detect every secret. Jarvis sends your prompt and the contents returned by its tools to the selected provider. Review your provider’s data policy before using it on private code.

Read and grep accept UTF-8 text files up to 5 MiB and return up to 51,200 characters plus truncation notices. Ask for a line range to continue reading (`startLine` and `endLine` are inclusive, starting at 1). An overlong line loses its remaining text. Grep reports skipped files and returns at most 500 matches with 2,000 characters per matching line. Listings and find results also have a 51,200-character page limit. Continue with the suggested `offset`.

From an interactive terminal, run `mypi -p "Run git status and summarize the changes"`. Jarvis shows each command and runs it only when you type `yes`. Press Enter, type anything else, or close the prompt to decline. Ctrl-C during approval cancels the run. `--allow-shell` requires an interactive terminal and keeps per-command approval. Pass `--no-shell` for a read-only session. Jarvis also uses read-only tools when input or standard error is redirected and approval is unavailable. On Windows, install [Git for Windows](https://git-scm.com/install/windows) to use Git Bash. macOS and Linux use `bash` from `PATH`.

Jarvis removes provider keys and common credential variables from the Bash environment. Approved commands run with your operating system permissions in the current folder. They can access other files, use the network, or modify your system. Review the full command before approving. Shell commands default to a 30-second timeout and support up to 120 seconds. Timeouts trigger termination with a short cleanup delay. Windows uses Git Bash's bundled `timeout`. Detached descendants can survive cancellation. The Bash tool returns a bounded tail of the command’s output.

## Troubleshooting

| If you see | Try this |
| --- | --- |
| `mypi` is missing after install | Open a new terminal and confirm the directory reported by `npm prefix -g` is on your Windows `PATH`. On macOS and Linux, check its `bin` subdirectory. |
| PowerShell blocks `mypi.ps1` | Run `mypi.cmd --help`, then use `mypi.cmd` in your usual commands. |
| A missing API key or a `401` response | Check that the correct provider key is set in the current terminal. Set `--provider` explicitly if you are using OpenAI or Anthropic. |
| A connection error with `anthropic` | Check network access to the Claude API. If you set `ANTHROPIC_BASE_URL`, confirm the custom endpoint is reachable. |
| Model unavailable or rate limited | Check your provider’s model access and quota. Use `--model` to select another tool-capable model. |
| Git Bash is missing | Install Git for Windows. For a custom installation, add its Bash directory to `PATH`. The built-in file tools work without Bash. |
| `--allow-shell` requires an interactive terminal | Run it in an interactive terminal. Omit the flag for automated or redirected runs. |

## Develop and package

From the reviewed source root, use a clean checkout. Each build replaces generated `dist/` files.

```sh
npm ci
npm run dev -- --help
npm test
npm pack --dry-run
npm pack
```

`npm run build` compiles TypeScript to `dist/`. The `mypi` launcher in `bin/` runs that JavaScript. The CLI in `src/main.ts` parses options and streams output, `src/agent/` runs the model and tool loop, `src/providers/` adapts model APIs, and `src/tools/` implements local inspection and the optional Bash tool.

## License

Jarvis is released under the [ISC License](LICENSE).
