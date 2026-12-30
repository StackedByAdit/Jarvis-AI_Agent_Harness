import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const bin = process.env.JARVIS_TEST_BIN || fileURLToPath(new URL("../bin/mypi.js", import.meta.url));
const mock = new URL("./mock-providers.mjs", import.meta.url).href;
const defaultConfigDir = mkdtempSync(join(tmpdir(), "jarvis-test-config-"));
after(() => rmSync(defaultConfigDir, { recursive: true, force: true }));

function run(args, { cwd, mode, input, configDir = defaultConfigDir } = {}) {
  const env = { ...process.env, JARVIS_TEST_MODE: mode, JARVIS_CONFIG_DIR: configDir };
  for (const key of ["OPENAI_API_KEY", "GROQ_API_KEY", "ANTHROPIC_API_KEY", "ANTHROPIC_BASE_URL", "ANTHROPIC_AUTH_TOKEN", "NODE_OPTIONS"]) delete env[key];
  if (mode && mode !== "key-file") {
    env.OPENAI_API_KEY = "fake-openai-key";
    env.GROQ_API_KEY = "fake-groq-key";
    env.ANTHROPIC_API_KEY = "fake-anthropic-key";
    env.AWS_SECRET_ACCESS_KEY = env.GH_TOKEN = "test-only";
  }
  const result = spawnSync(process.execPath, [...(mode ? ["--import", mock] : []), resolve(bin), ...args], {
    cwd, env, input, encoding: "utf8", timeout: 15000,
  });
  if (result.error) throw result.error;
  return result;
}

function createProject(t) {
  const project = mkdtempSync(join(tmpdir(), "jarvis-cli-test-"));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  writeFileSync(join(project, "notes.txt"), "CLI smoke fixture\n");
  return project;
}

test("help and version run without credentials", () => {
  const help = run(["--help"]);
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /--no-shell/);
  assert.match(help.stdout, /--max-turns/);
  assert.match(help.stdout, /--allow-shell/);
  assert.match(help.stdout, /--yolo/);
  const version = run(["--version"]);
  assert.equal(version.status, 0, version.stderr);
  assert.match(version.stdout, /^\d+\.\d+\.\d+\s*$/);
});

test("missing keys, invalid providers, and noninteractive shell exit cleanly", () => {
  for (const [args, message] of [
    [["--provider", "openai"], /Set OPENAI_API_KEY/],
    [["--provider", "constructor"], /Unknown provider/],
    [["--allow-shell"], /requires an interactive terminal/],
    [["--yolo"], /requires an interactive terminal/],
    [["--yolo", "--no-shell"], /cannot be combined/],
    [["--yolo", "--allow-shell"], /cannot be combined/],
    [["--key-file", "missing-env-for-jarvis-test"], /ENOENT/],
    ...["0", "-1", "1.5", "abc", "9007199254740992"].map(value => [[`--max-turns=${value}`], /positive safe integer/]),
  ]) {
    const result = run(["-p", "test", ...args]);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, message);
  }
});

test("the CLI streams answers after reading a local file across provider adapters", (t) => {
  const cwd = createProject(t);
  for (const provider of ["groq", "openai", "anthropic", "anthropic-openai"]) {
    const result = run(["--provider", provider, "-p", "Read notes"], { cwd, mode: "read" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /tools? (request )?completed\./i);
    assert.match(result.stderr, /input, .* output tokens/);
    assert.match(result.stderr, /total: 6 input, 8 output tokens/);
  }
});

test("credentials supplied in a key file use the selected provider", (t) => {
  const cwd = createProject(t);
  writeFileSync(join(cwd, ".env"), "OPENAI_API_KEY=test-key-from-file\n");
  const override = run(["--provider", "openai", "--key-file", "missing", "--model", "custom", "-p", "test"], { cwd, mode: "override" });
  assert.equal(override.status, 0, override.stderr);
  const result = run(["--provider", "openai", "--key-file", ".env", "-p", "Read notes"], {
    cwd, mode: "key-file",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Tool request completed/);
});

test("a remembered key file works across folders and can be forgotten", (t) => {
  const setupDir = createProject(t);
  const nextProject = createProject(t);
  const configDir = join(setupDir, "config");
  const keyFile = join(setupDir, ".env");
  writeFileSync(keyFile, "OPENAI_API_KEY=test-key-from-file\n");
  const setup = run(["--remember-key-file", ".env"], { cwd: setupDir, configDir });
  assert.equal(setup.status, 0, setup.stderr);
  assert.equal(JSON.parse(readFileSync(join(configDir, "key-file.json"), "utf8")), keyFile);
  const prompt = ["--provider", "openai", "-p", "Read notes"];
  const result = run(prompt, { cwd: nextProject, mode: "key-file", configDir });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /Tool request completed/);
  const removed = run(["--forget-key-file"], { cwd: nextProject, configDir });
  assert.equal(removed.status, 0, removed.stderr);
  assert.match(run(prompt, { cwd: nextProject, configDir }).stderr, /Set OPENAI_API_KEY/);
  assert.ok(existsSync(keyFile));
});

test("the file tools reject secrets and paths outside the current project", (t) => {
  const cwd = createProject(t);
  writeFileSync(join(cwd, ".env"), "OPENAI_API_KEY=private-test-fixture\n");
  for (const mode of ["outside", "dot-env"]) {
    const result = run(["--provider", "openai", "-p", "Read a blocked path"], { cwd, mode });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /File tools can only access the current project/);
    assert.doesNotMatch(result.stderr, /private-test-fixture/);
  }
});

test("Bash stays disabled for noninteractive and read-only runs, and declining leaves the project untouched", (t) => {
  const cwd = createProject(t);
  const args = ["--provider", "openai", "-p", "Run a test command"];
  const disabled = run(args, { cwd, mode: "disabled" });
  assert.equal(disabled.status, 0, disabled.stderr);
  assert.match(disabled.stderr, /unknown tool name bash/);
  const readOnly = run([...args, "--no-shell"], { cwd, mode: "read-only" });
  assert.equal(readOnly.status, 0, readOnly.stderr);
  assert.match(readOnly.stderr, /unknown tool name bash/);
  const declined = run(args, { cwd, mode: "decline", input: "no\n" });
  assert.equal(declined.status, 0, declined.stderr);
  assert.match(declined.stderr, /Shell command declined/);
  const cancelled = run(args, { cwd, mode: "decline", input: "\x03" });
  assert.equal(cancelled.status, 1, cancelled.stderr);
  assert.match(cancelled.stderr, /approval cancelled/);
  assert.equal(existsSync(join(cwd, "command-ran.txt")), false);
});

test("--yolo runs successive Bash commands without prompting", (t) => {
  const cwd = createProject(t);
  const result = run(["-p", "test", "--yolo"], { cwd, mode: "yolo" });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(readFileSync(join(cwd, "marker.txt"), "utf8"), "xx");
  assert.doesNotMatch(result.stderr, /Type yes/);
  assert.equal(result.stderr.match(/Bash command \(quoted\)/g)?.length, 2);
  assert.equal(result.stdout.trim(), "done");
});

test("an approved command runs without inheriting provider secrets", (t) => {
  const cwd = createProject(t);
  const args = ["--provider", "openai", "-p", "Run a test command"];
  const approved = run(args, { cwd, mode: "approve", input: "yes\n" });
  assert.equal(approved.status, 0, approved.stderr);
  assert.match(approved.stdout, /Tool request completed/);
  assert.equal(existsSync(join(cwd, "command-ran.txt")), true);
});

test("incomplete responses and invalid tool arguments fail before any tool starts", () => {
  for (const [mode, message, provider = "groq"] of [
    ["length", /truncated/], ["length-text", /truncated/], ["interrupted", /ended early/],
    ["empty", /Empty/], ["missing-call", /incomplete/], ["inconsistent", /Incomplete/],
    ["filtered", /content_filter/], ["args:{", /Invalid JSON/], ["args:", /Invalid JSON/],
    ["args:null", /JSON object/], ["args:[]", /JSON object/], ["args:1", /JSON object/],
    ["length", /truncated/, "anthropic"], ["malformed", /Invalid JSON/, "anthropic"],
    ["missing-usage", /Invalid anthropic stream/, "anthropic"],
    ["interrupted", /stream ended/i, "anthropic"],
  ]) {
    const result = run(["--provider", provider, "-p", "test"], { mode });
    assert.equal(result.status, 1, mode);
    assert.match(result.stderr, message);
    assert.doesNotMatch(result.stderr, /Running /);
    if (mode === "length-text") assert.equal(result.stdout, "partial");
  }
});

test("turn limits and consecutive identical results stop additional requests", (t) => {
  const cwd = createProject(t);
  for (const [limit, count, message] of [["2", 1, /Turn limit reached/], ["5", 3, /identical turns/]]) {
    const result = run(["-p", "test", "--max-turns", limit], { cwd, mode: "repeat" });
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(result.stderr.match(/Running read/g)?.length, count);
  }
});

test("provider errors retain status without credentials or request details", () => {
  const offline = run(["-p", "test"], { mode: "connection" });
  assert.equal(offline.status, 1);
  assert.match(offline.stderr, /connection/i);
  for (const status of [401, 404, 429]) {
    const result = run(["-p", "test"], { mode: "status:" + status });
    assert.equal(result.status, 1);
    assert.match(result.stderr, new RegExp(status + (status === 401 ? " Authentication" : " Model unavailable")));
    assert.doesNotMatch(result.stderr, /fake-groq-key|sensitive fixture/);
  }
});

test("last turn never starts an approved command or a batch", (t) => {
  const cwd = createProject(t);
  for (const [mode, provider] of [["approve", "openai"], ["read", "anthropic"]]) {
    const result = run(["-p", "test", "--provider", provider, "--max-turns", "1"], { cwd, mode, input: "yes\n" });
    assert.equal(result.status, 1);
    assert.equal(existsSync(join(cwd, "command-ran.txt")), false);
    assert.doesNotMatch(result.stderr, /Type yes|Running /);
    assert.match(result.stderr, /Turn limit reached.*no tools/i);
  }
  assert.equal(run(["-p", "test", "--max-turns", "1"], { cwd, mode: "answer" }).status, 0);
});

test("missing trailers and malformed envelopes fail without dispatch", (t) => {
  for (const mode of ["eof", "envelope"]) {
    const result = run(["-p", "test"], { cwd: createProject(t), mode });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /incomplete|invalid.*stream/i);
    assert.doesNotMatch(result.stderr, /Running |Cannot read properties/);
  }
});

test("usage handles missing, partial, cached and interrupted turns", (t) => {
  const cwd = createProject(t);
  for (const [mode, provider, expected] of [
    ["answer", "openai", /unknown input, unknown output/],
    ["partial", "groq", /3 input, 4 output tokens.*partial/],
    ["unknown", "anthropic", /unknown input, unknown output/],
    ["interrupted", "anthropic", /3 input, 4 output tokens.*partial/],
    ["interrupted", "groq", /3 input, 4 output tokens.*partial/],
  ]) {
    const result = run(["--provider", provider, "-p", "test"], { cwd, mode });
    assert.equal(result.status, mode === "interrupted" ? 1 : 0, result.stderr);
    assert.match(result.stderr, expected);
    assert.doesNotMatch(result.stderr, /NaN/);
  }
});

test("all SDK routes preserve three turns, parallel IDs and failed results", (t) => {
  const cwd = createProject(t);
  for (const provider of ["anthropic", "groq", "openai", "anthropic-openai"]) {
    const result = run(["--provider", provider, "-p", "test", "--max-turns", "3"], { cwd, mode: "history" });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /done/);
    assert.match(result.stderr, provider === "anthropic" ? /27 input, 12 output tokens/ : /9 input, 12 output tokens/);
    assert.doesNotMatch(result.stdout, /opaque|fixture/);
  }
});

test("bad path fields cannot select matching files", (t) => {
  const cwd = createProject(t);
  writeFileSync(join(cwd, "undefined"), "unexpected");
  for (const mode of ["args:{}", 'args:{"path":["notes.txt"]}']) {
    const result = run(["-p", "test"], { cwd, mode });
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stderr, /Error.*path/);
    assert.doesNotMatch(result.stderr, /Running read/);
  }
});
