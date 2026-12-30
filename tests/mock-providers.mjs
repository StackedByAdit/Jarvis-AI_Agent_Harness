import assert from "node:assert/strict";

function sse(events, anthropic = false) {
  const chunks = events.map((event) =>
    (anthropic ? "event: " + event.type + "\n" : "") + "data: " + JSON.stringify(event) + "\n\n");
  return new Response(chunks.join("") + (anthropic || process.env.JARVIS_TEST_MODE === "eof" ? "" : "data: [DONE]\n\n"), {
    headers: { "content-type": "text/event-stream" },
  });
}

function openAIRequest(url, request) {
  assert.ok(url.endsWith("/chat/completions"), url);
  const last = request.messages.at(-1);
  const mode = process.env.JARVIS_TEST_MODE;
  const toolNames = request.tools.map(({ function: tool }) => tool.name);
  const shellEnabled = mode === "approve" || mode === "decline" || mode === "yolo";
  assert.equal(toolNames.includes("bash"), shellEnabled);
  const system = request.messages[0];
  assert.equal(system.role, "system");
  const chunk = (delta, reason = null) => ({ choices: [{ delta, finish_reason: reason }] });
  if (mode === "yolo") {
    assert.match(system.content, /Commands run automatically/);
    const turn = request.messages.filter(m => m.role === "tool").length;
    if (turn) assert.equal(last.content, "\n[exit: 0]");
    if (turn === 2) return sse([chunk({ content: "done" }, "stop")]);
    const args = { command: "printf x >> marker.txt" };
    return sse([chunk({ tool_calls: [{ index: 0, id: "call_" + turn,
      function: { name: "bash", arguments: JSON.stringify(args) } }] }, "tool_calls")]);
  } else if (shellEnabled) {
    assert.match(system.content, /Bash is enabled.*modify files.*user approves/);
  } else {
    assert.match(system.content, /read-only.*interactive terminal.*without --no-shell.*requires approval/);
  }
  const usage = { choices: [], usage: { prompt_tokens: 3, completion_tokens: 4 } };
  if (mode === "override") {
    assert.equal(request.model, "custom");
    assert.equal(request.reasoning_effort, undefined);
    return sse([chunk({ content: "ok" }, "stop")]);
  }
  if (mode === "envelope") return sse([{ unexpected: true }]);
  if (mode === "answer") return sse([chunk({ content: "done" }, "stop")]);
  if (mode === "history") {
    const round = request.messages.filter(m => m.role === "assistant").length;
    const meter = request.model.startsWith("qwen") ? { choices: [], x_groq: { usage: usage.usage } } : usage;
    if (round) {
      const previous = request.messages.at(-3);
      assert.equal(previous.role, "assistant");
      assert.equal(previous.content, "checking");
      const ids = previous.tool_calls.map(c => c.id);
      assert.deepEqual(ids, ["a" + round, "b" + round]);
      assert.deepEqual(request.messages.slice(-2).map(m => m.tool_call_id), ids);
      assert.match(request.messages.at(-2).content, /CLI smoke/);
      assert.match(last.content, /Error/);
      assert.ok(!last.content.includes(process.cwd()));
    }
    if (round === 2) return sse([chunk({ content: "done" }, "stop"), meter]);
    const tool_calls = ["notes.txt", "missing"].map((path, index) => ({
      index, id: (index ? "b" : "a") + (round + 1), type: "function",
      function: { name: "read", arguments: JSON.stringify({ path }) },
    }));
    return sse([chunk({ content: "checking", tool_calls }, "tool_calls"), meter]);
  }
  if (mode === "length-text") return sse([chunk({ content: "partial" }, "length")]);
  if (mode === "empty") return sse([chunk({}, "stop")]);
  if (mode === "missing-call") return sse([chunk({}, "tool_calls")]);
  if (last.role === "tool" && mode !== "repeat") {
    if (mode === "partial") return sse([chunk({ content: "done" }, "stop"), { choices: [], usage: {} }]);
    if (mode.startsWith("args:")) assert.match(last.content, /Error.*path/);
    else if (mode === "approve") assert.equal(last.content, "approved-test\n[exit: 0]");
    else if (mode === "decline") assert.match(last.content, /Shell command declined/);
    else if (mode === "disabled" || mode === "read-only") assert.match(last.content, /unknown tool name bash/);
    else if (["outside", "dot-env"].includes(mode)) assert.match(last.content, /only access the current project/);
    else assert.match(last.content, /CLI smoke fixture/);
    return sse([chunk({ content: "Tool request " }), chunk({ content: "completed." }, "stop"), usage]);
  }

  const name = ["approve", "decline", "disabled", "read-only"].includes(mode) ? "bash" : "read";
  const path = mode === "outside" ? "../other.txt" : mode === "dot-env" ? ".env" : "notes.txt";
  const args = name === "read" ? { path } : {
    command: "printf '%s' approved-test > command-ran.txt; printf '%s' \"${OPENAI_API_KEY-}${ANTHROPIC_API_KEY-}${GROQ_API_KEY-}${AWS_SECRET_ACCESS_KEY-}${GH_TOKEN-}approved-test\"",
  };
  const json = mode.startsWith("args:") ? mode.slice(5) : JSON.stringify(args);
  const reason = { length: "length", interrupted: null, inconsistent: "stop", filtered: "content_filter" };
  return sse([
    chunk({ tool_calls: [{ index: 0, id: "call_1", function: { name, arguments: json.slice(0, 3) } }] }),
    chunk({ tool_calls: [{ index: 0, function: { arguments: json.slice(3) } }] }),
    chunk({}, Object.hasOwn(reason, mode) ? reason[mode] : "tool_calls"), usage,
  ]);
}

function anthropicRequest(request) {
  const mode = process.env.JARVIS_TEST_MODE;
  assert.match(request.system, /read-only.*interactive terminal.*without --no-shell.*requires approval/);
  const last = request.messages.at(-1);
  const initial = typeof last.content === "string";
  const message = {
    id: "msg_test", type: "message", role: "assistant", content: [], model: request.model,
    stop_reason: null, stop_sequence: null, usage: { input_tokens: 3, output_tokens: 0 },
  };
  const events = [{ type: "message_start", message }];
  function addBlock(index, block, delta) {
    events.push(
      { type: "content_block_start", index, content_block: block },
      { type: "content_block_delta", index, delta },
      { type: "content_block_stop", index },
    );
  }

  if (mode === "history") {
    message.usage.cache_creation_input_tokens = 2;
    message.usage.cache_read_input_tokens = 3;
    const round = request.messages.filter(m => m.role === "assistant").length;
    const thinking = { type: "thinking", thinking: "", signature: "fixture" };
    const redacted = { type: "redacted_thinking", data: "opaque" };
    if (round) {
      const previous = request.messages.at(-2).content;
      assert.deepEqual(previous.slice(0, 2), [thinking, redacted]);
      assert.deepEqual(previous.slice(2).map(b => b.id), ["a" + round, "b" + round]);
      assert.deepEqual(last.content.map(b => [b.tool_use_id, b.is_error]), [["a" + round, false], ["b" + round, true]]);
    }
    if (round < 2) {
      addBlock(0, { ...thinking, signature: "" }, { type: "signature_delta", signature: thinking.signature });
      events.push({ type: "content_block_start", index: 1, content_block: redacted }, { type: "content_block_stop", index: 1 });
      for (const [i, path] of ["notes.txt", "missing"].entries()) {
        addBlock(i + 2, { type: "tool_use", id: (i ? "b" : "a") + (round + 1), name: "read", input: {} },
          { type: "input_json_delta", partial_json: JSON.stringify({ path }) });
      }
    } else addBlock(0, { type: "text", text: "" }, { type: "text_delta", text: "done" });
  } else if (initial) {
    for (const [index, name] of ["read", "stat"].entries()) {
      addBlock(index, { type: "tool_use", id: "tool_" + index, name, input: {} },
        { type: "input_json_delta", partial_json: mode === "malformed" && index === 1 ? '{"path":"notes.txt"' : '{"path":"notes.txt"}' });
    }
  } else {
    assert.equal(last.role, "user");
    assert.deepEqual(last.content.map((entry) => entry.tool_use_id), ["tool_0", "tool_1"]);
    assert.match(last.content[0].content, /CLI smoke fixture/);
    assert.match(last.content[1].content, /type: file/);
    addBlock(0, { type: "text", text: "" }, { type: "text_delta", text: "Anthropic tools completed." });
  }
  const hasTools = mode === "history" ? request.messages.length < 5 : initial;
  events.push(
    { type: "message_delta", delta: { stop_reason: hasTools ? "tool_use" : "end_turn" }, usage: { output_tokens: 4 } },
    { type: "message_stop" },
  );
  if (mode === "unknown") {
    message.usage = {};
    events.at(-2).usage = {};
  }
  if (mode === "missing-usage") delete events.at(-2).usage;
  if (mode === "history") events.at(-2).usage.cache_read_input_tokens = 4;
  if (mode === "length") events.at(-2).delta.stop_reason = "max_tokens";
  if (mode === "interrupted") events.pop();
  return sse(events, true);
}

globalThis.fetch = async (url, options) => {
  const mode = process.env.JARVIS_TEST_MODE;
  if (mode === "connection") throw new TypeError("test offline");
  if (mode.startsWith("status:")) {
    const error = { message: "Model unavailable fake-groq-key", request: "sensitive fixture" };
    return Response.json({ error }, { status: Number(mode.slice(7)), headers: { "x-should-retry": "false" } });
  }
  if (mode === "key-file") {
    assert.equal(new Headers(options.headers).get("authorization"), "Bearer test-key-from-file");
  }
  const request = JSON.parse(options.body);
  if (mode === "history") {
    const expected = String(url).includes("groq") ? "qwen/qwen3.8-27b" :
      String(url).includes("anthropic") ? "claude-sonnet-5" : "gpt-6-luna";
    assert.equal(request.model, expected);
    assert.equal(request.reasoning_effort, expected === "gpt-6-luna" ? "none" : undefined);
  }
  return String(url).endsWith("/v1/messages") ? anthropicRequest(request) : openAIRequest(String(url), request);
};

if (["approve", "decline", "read-only", "yolo"].includes(process.env.JARVIS_TEST_MODE)) {
  Object.defineProperty(process.stdin, "isTTY", { value: true });
  Object.defineProperty(process.stderr, "isTTY", { value: true });
}
