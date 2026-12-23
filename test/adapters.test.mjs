import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

async function run(t, backend, script, { abortAfter, mode, effort } = {}) {
  const { runProtocol } = await import("../src/adapters.ts");
  const root = await mkdtemp(join(tmpdir(), "pi-adapter-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "fake.cjs");
  await writeFile(file, script);
  const controller = new AbortController(),
    events = [];
  let persisted = false;
  let timer;
  if (abortAfter) timer = setTimeout(() => controller.abort(), abortAfter);
  try {
    return {
      events,
      result: await runProtocol(
        backend,
        {
          backend,
          mode,
          effort,
          runId: "fixture",
          cwd: root,
          prompt: "test",
          write: false,
          timeoutMs: 2000,
        },
        {
          signal: controller.signal,
          emit: (event) => events.push(event),
          onProcess: async () => {
            persisted = true;
          },
        },
        {
          plan: {
            command: process.execPath,
            args: [file],
            cwd: root,
            graceMs: 100,
          },
          input:
            backend === "antigravity"
              ? '{"event":"user","message":{"content":"test"}}\n'
              : "test",
          cleanup: async () => {},
        },
      ),
      persisted,
    };
  } finally {
    clearTimeout(timer);
  }
}
const emit = (records) =>
  `process.stdin.resume();process.stdin.on('end',()=>{${records.map((value) => `console.log(${JSON.stringify(JSON.stringify(value))});`).join("")}});`;
test("Codex requires turn.completed, keeps native usage, and ignores progress as final text", async (t) => {
  const { result, events } = await run(
    t,
    "codex",
    emit([
      { type: "thread.started", thread_id: "t1" },
      {
        type: "item.completed",
        item: { type: "agent_message", text: "answer" },
      },
      {
        type: "turn.completed",
        usage: { input_tokens: 12, output_tokens: 7, cached_input_tokens: 3 },
      },
    ]),
  );
  assert.equal(result.outcome, "succeeded");
  assert.equal(result.text, "answer");
  assert.equal(result.usage.outputTokens, 7);
  assert.equal(result.usage.costUsd, undefined);
  assert.ok(events.some((event) => event.type === "finished"));
  const incomplete = await run(
    t,
    "codex",
    emit([
      {
        type: "item.completed",
        item: { type: "agent_message", text: "unfinished" },
      },
    ]),
  );
  assert.equal(incomplete.result.error.code, "missing_terminal_result");
});
test("Claude stream result is authoritative and exposes final cost", async (t) => {
  const { result, events } = await run(
    t,
    "claude",
    emit([
      { type: "system", subtype: "init", model: "model-1", session_id: "s" },
      {
        type: "assistant",
        message: { content: [{ type: "text", text: "interim" }] },
      },
      {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "t1",
              name: "Read",
              input: { file_path: "/x/web.tsx" },
            },
          ],
        },
      },
      {
        type: "user",
        message: {
          content: [{ type: "tool_result", tool_use_id: "t1", content: "ok" }],
        },
      },
      {
        type: "result",
        subtype: "success",
        is_error: false,
        result: "final",
        total_cost_usd: 0.42,
        usage: { input_tokens: 10, output_tokens: 20 },
      },
    ]),
  );
  assert.equal(result.text, "final");
  assert.equal(result.usage.costUsd, 0.42);
  assert.equal(result.model, "model-1");
  assert.ok(
    events.some(
      (event) =>
        event.type === "progress" &&
        event.category === "text" &&
        event.text === "Generating response" &&
        event.delta === "interim" &&
        event.replace === true,
    ),
  );
  const tools = events.filter(
    (event) => event.type === "progress" && event.category === "tool",
  );
  assert.deepEqual(
    tools.map((event) => event.step),
    [
      { state: "active", tool: "Read", target: "/x/web.tsx" },
      { state: "done", tool: "Read", target: "/x/web.tsx" },
    ],
  );
});
test("Grok and Antigravity retain their own result semantics", async (t) => {
  const grok = await run(
    t,
    "grok",
    emit([{ type: "end", stopReason: "max_turns", text: "answer" }]),
  );
  assert.equal(grok.result.outcome, "failed");
  const agy = await run(
    t,
    "antigravity",
    emit([
      { event: "init", init: { model: "chosen" } },
      {
        event: "result",
        result: {
          status: "SUCCESS",
          response: "answer",
          usage: { input_tokens: 10, output_tokens: 2 },
        },
      },
    ]),
  );
  assert.equal(agy.result.outcome, "succeeded");
  assert.equal(agy.result.text, "answer");
});
test("Antigravity reports tool steps, their outcome and text progress", async (t) => {
  const { result, events } = await run(
    t,
    "antigravity",
    emit([
      { event: "init", init: { model: "gemini-4-neon-high" } },
      {
        event: "step_update",
        step_update: {
          step_index: 1,
          state: "ACTIVE",
          step_type: "tool",
          tool_name: "read_file",
          tool_info: {
            name: "read_file",
            parameters: { Path: "/Users/x/Projects/sample-app/web.tsx" },
          },
        },
      },
      {
        event: "step_update",
        step_update: {
          step_index: 1,
          state: "DONE",
          step_type: "tool",
          tool_name: "read_file",
          duration_seconds: 0.3,
          tool_info: {
            name: "read_file",
            parameters: { Path: "/Users/x/Projects/sample-app/web.tsx" },
            output: "233 lines, 9802 bytes",
          },
        },
      },
      {
        event: "step_update",
        step_update: {
          step_index: 2,
          state: "DONE",
          step_type: "agent_response",
          usage: {
            input_tokens: 18933,
            output_tokens: 100,
            cache_read_tokens: 0,
          },
        },
      },
      {
        event: "step_update",
        step_update: {
          step_index: 3,
          state: "DONE",
          step_type: "agent_response",
          usage: {
            input_tokens: 2465,
            output_tokens: 86,
            cache_read_tokens: 16712,
          },
        },
      },
      {
        event: "step_update",
        step_update: {
          step_index: 2,
          state: "ERROR",
          step_type: "tool",
          tool_name: "run_command",
          tool_info: {
            name: "run_command",
            parameters: { CommandLine: "ls /Users/x/Projects/sample-app" },
            error: {
              type: "TOOL_ERROR",
              message: "permission check failed\nDo not attempt to circumvent",
            },
          },
        },
      },
      {
        event: "step_update",
        step_update: {
          step_index: 3,
          state: "ACTIVE",
          step_type: "agent_response",
          text_delta: "The name is ",
        },
      },
      {
        event: "result",
        result: { status: "SUCCESS", response: "The name is sample-app." },
      },
    ]),
  );
  assert.equal(result.outcome, "succeeded");
  assert.equal(result.text, "The name is sample-app.");
  const tools = events.filter(
    (event) => event.type === "progress" && event.category === "tool",
  );
  assert.deepEqual(
    tools.map((event) => event.text),
    [
      "read_file /Users/x/Projects/sample-app/web.tsx",
      "read_file /Users/x/Projects/sample-app/web.tsx · 233 lines, 9802 bytes",
      "run_command ls /Users/x/Projects/sample-app · error: permission check failed",
    ],
  );
  assert.deepEqual(
    tools.map((event) => event.step),
    [
      {
        state: "active",
        tool: "read_file",
        target: "/Users/x/Projects/sample-app/web.tsx",
      },
      {
        state: "done",
        tool: "read_file",
        target: "/Users/x/Projects/sample-app/web.tsx",
        detail: "233 lines, 9802 bytes",
        durationMs: 300,
      },
      {
        state: "error",
        tool: "run_command",
        target: "ls /Users/x/Projects/sample-app",
        detail: "error: permission check failed",
      },
    ],
  );
  const usageEvents = events.filter((event) => event.type === "usage");
  assert.equal(usageEvents.length, 2);
  assert.deepEqual(usageEvents[0].totals, {
    inputTokens: 18933,
    outputTokens: 100,
    cacheReadTokens: 0,
    completeness: "interim",
  });
  assert.deepEqual(usageEvents[1].totals, {
    inputTokens: 21398,
    outputTokens: 186,
    cacheReadTokens: 16712,
    completeness: "interim",
  });
  // Text progress is shown as a phase, not its delta, so the job card stays one line; the delta goes on for the
  // live output view.
  assert.ok(
    events.some(
      (event) =>
        event.type === "progress" &&
        event.category === "text" &&
        event.text === "Generating response" &&
        event.delta === "The name is ",
    ),
  );
});
test("Grok streaming-json reports tool progress and completes from end", async (t) => {
  const { result, events } = await run(
    t,
    "grok",
    emit([
      { type: "thought", data: "thinking" },
      {
        type: "tool_call",
        toolCallId: "c1",
        title: "Read",
        toolName: "read_file",
        status: "in_progress",
      },
      {
        type: "tool_call_update",
        toolCallId: "c1",
        status: "completed",
      },
      { type: "text", data: "ans" },
      { type: "text", data: "wer" },
      {
        type: "usage",
        stopReason: "end_turn",
        usage: { input_tokens: 10, output_tokens: 5 },
      },
      {
        type: "end",
        stopReason: "end_turn",
        sessionId: "session-1",
        total_cost_usd: 0.42,
        usage: {
          input_tokens: 10,
          output_tokens: 5,
          cache_read_input_tokens: 2,
        },
      },
    ]),
  );
  assert.equal(result.outcome, "succeeded");
  assert.equal(result.text, "answer");
  assert.equal(result.usage.costUsd, 0.42);
  assert.equal(result.usage.cacheReadTokens, 2);
  assert.equal(result.nativeId, "session-1");
  assert.ok(
    events.some(
      (event) =>
        event.type === "progress" &&
        event.category === "tool" &&
        event.text === "Read (read_file) · in_progress",
    ),
  );
  assert.ok(
    events.some(
      (event) =>
        event.type === "progress" &&
        event.category === "tool" &&
        event.text === "Read (read_file) · completed",
    ),
  );
});
test("a fast non-zero CLI exit keeps its classified failure instead of protocol_error", async (t) => {
  const { result } = await run(
    t,
    "codex",
    `process.stderr.write("unauthorized token\\n"); process.exit(1);`,
  );
  assert.equal(result.outcome, "failed");
  assert.equal(result.error.code, "cli_exit");
  assert.match(result.error.message, /Authentication failed/);
});
test("native requested configuration reports the requested effort", async (t) => {
  const { events } = await run(
    t,
    "codex",
    emit([
      { type: "turn.completed", usage: { input_tokens: 1, output_tokens: 1 } },
    ]),
    { effort: "high" },
  );
  const configuration = events.find((event) => event.type === "configuration");
  assert.equal(configuration?.evidence, "requested");
  assert.equal(configuration?.effort, "high");
});
test("Pi uses RPC acceptance, agent_settled and authoritative session totals", async (t) => {
  const script = `const rl=require('node:readline').createInterface({input:process.stdin});const send=x=>console.log(JSON.stringify(x));rl.on('line',line=>{const q=JSON.parse(line);if(q.type==='get_state')send({type:'response',id:q.id,command:q.type,success:true,data:{model:{id:'chosen',provider:'test'}}});if(q.type==='prompt'){send({type:'response',id:q.id,command:q.type,success:true,data:{disposition:'started'}});send({type:'message_update',assistantMessageEvent:{type:'text_delta',delta:'interim'}});send({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'final'}],usage:{input:2,output:3,cost:{total:.1}}}});send({type:'agent_end'});setTimeout(()=>send({type:'agent_settled'}),20);}if(q.type==='get_session_stats')send({type:'response',id:q.id,command:q.type,success:true,data:{tokens:{input:4,output:6},cost:.2}});});`;
  const { result, persisted } = await run(t, "pi", script);
  assert.equal(persisted, true);
  assert.equal(result.text, "final");
  assert.equal(result.usage.costUsd, 0.2);
  assert.equal(result.usage.outputTokens, 6);
  assert.equal(result.outcome, "succeeded");
});
test("Pi handled prompt does not wait forever for a run that never started", async (t) => {
  const script = `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);console.log(JSON.stringify({type:'response',id:q.id,command:q.type,success:true,data:q.type==='prompt'?{disposition:'handled'}:{}}));});`;
  const { result } = await run(t, "pi", script);
  assert.equal(result.error.code, "prompt_not_started");
});
test("Pi cancellation sends abort over RPC before terminating", async (t) => {
  const script = `require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);console.log(JSON.stringify({type:'response',id:q.id,command:q.type,success:true,data:q.type==='prompt'?{disposition:'started'}:{}}));if(q.type==='abort'){console.log(JSON.stringify({type:'message_end',message:{role:'assistant',stopReason:'aborted',content:[{type:'text',text:'abort received'}]}}));console.log(JSON.stringify({type:'agent_settled'}));}});`;
  const { result } = await run(t, "pi", script, { abortAfter: 100 });
  assert.equal(result.outcome, "cancelled");
  assert.equal(result.cleanupConfirmed, true);
});

test("Pi retains completed message totals when stats fail, without counting duplicate endings twice", async (t) => {
  const script = `const send=x=>console.log(JSON.stringify(x));require('node:readline').createInterface({input:process.stdin}).on('line',line=>{const q=JSON.parse(line);send({type:'response',id:q.id,command:q.type,success:q.type!=='get_session_stats',data:q.type==='prompt'?{disposition:'started'}:{}});if(q.type==='prompt'){for(const count of [2,3]){send({type:'message_start',message:{role:'assistant'}});const end={type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'partial'}],usage:{input:count,output:count,cost:{total:.1}}}};send(end);send(end);}send({type:'message_start',message:{role:'assistant'}});send({type:'message_end',message:{role:'assistant',stopReason:'error',content:[]}});send({type:'agent_settled'});}});`;
  const { result } = await run(t, "pi", script);
  assert.equal(result.outcome, "failed");
  assert.equal(result.usage.inputTokens, 5);
  assert.equal(result.usage.costUsd, 0.2);
  assert.equal(result.usage.completeness, "interim");
});

test("Pi keeps the warning that final usage is unavailable when the child exits at once", async (t) => {
  // Settling and exiting in the same tick closes the transport, so the stats
  // request can only fail. The warning that says so is written after the result
  // object exists, and a reader that runs first returns it without the warning.
  const script = `const send=x=>console.log(JSON.stringify(x));const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const q=JSON.parse(line);if(q.type==='get_state')send({type:'response',id:q.id,command:q.type,success:true,data:{model:{id:'chosen',provider:'test'}}});if(q.type==='prompt'){send({type:'response',id:q.id,command:q.type,success:true,data:{disposition:'started'}});send({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'final'}]}});send({type:'agent_settled'});process.exit(0);}});`;
  const { result } = await run(t, "pi", script);
  assert.equal(result.outcome, "succeeded");
  assert.equal(
    result.usage.completeness,
    "interim",
    "the read waits for finalization to settle the usage field",
  );
  assert.ok(
    (result.warnings ?? []).some((warning) => /usage/i.test(warning)),
    "the result names the totals that are missing",
  );
});

test("Pi session totals win when the stats reply lands after settling", async (t) => {
  // Locks the intended final shape under a late reply. The transport stays open
  // here, so this case also passed before the read was moved after finalization.
  const script = `const send=x=>console.log(JSON.stringify(x));const rl=require('node:readline').createInterface({input:process.stdin});rl.on('line',line=>{const q=JSON.parse(line);if(q.type==='get_state')send({type:'response',id:q.id,command:q.type,success:true,data:{model:{id:'chosen',provider:'test'}}});if(q.type==='prompt'){send({type:'response',id:q.id,command:q.type,success:true,data:{disposition:'started'}});send({type:'message_end',message:{role:'assistant',stopReason:'stop',content:[{type:'text',text:'final'}],usage:{input:2,output:3,cost:{total:.1}}}});send({type:'agent_settled'});}if(q.type==='get_session_stats')setTimeout(()=>{send({type:'response',id:q.id,command:q.type,success:true,data:{tokens:{input:4,output:6},cost:.2}});process.exit(0);},60);});`;
  const { result } = await run(t, "pi", script);
  assert.equal(result.outcome, "succeeded");
  assert.equal(result.usage.completeness, "final");
  assert.equal(result.usage.costUsd, 0.2);
  assert.equal(result.usage.inputTokens, 4);
});
