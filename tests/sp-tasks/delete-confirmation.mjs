import assert from "node:assert/strict";
import test from "node:test";
import { registerStructureTools } from "../../sp-tasks/lib/structure-tools.js";
import { registerExtendedTools } from "../../sp-tasks/lib/extended-tools.js";
import { SpError } from "../../sp-tasks/lib/sp.js";

globalThis.fetch = async () => { throw new Error("Real network is forbidden in deletion confirmation tests"); };
const clone = (value) => structuredClone(value);
const token = "PRIVATE_DELETE_HOST_CALL_TOKEN";
const context = Object.freeze({ sessionPath: "fixture/private-delete-session", callToken: token, document: { access: { token } } });
const kinds = [
  { kind: "project", tool: "sp_tasks_projects", op: "projects.delete", idKey: "projectId", flag: "allowCascade", id: "project-1", title: " Work " },
  { kind: "counter", tool: "sp_tasks_counter_config", op: "counters.delete", idKey: "counterId", flag: "allowHistoryDelete", id: "counter-1", title: " Water " },
];
const businessArgs = (target) => ({ action: "delete", [target.idKey]: target.id, confirmTitle: target.title, [target.flag]: true });
const inputFor = (target) => ({ ...businessArgs(target), context });

async function setup() {
  const tools = new Map();
  const state = {
    prompts: [], calls: [], writes: [], errors: [], events: [], statusCalls: 0, guardArgs: null,
    ask: async () => ({ action: "confirmed" }),
    rows: new Map(kinds.map((target) => [target.id, { id: target.id, title: target.title }])),
  };
  const sdk = {
    tools: { register: async (definition) => { tools.set(definition.name, definition); } },
    userInteraction: { ask: async (request) => {
      state.events.push("ask");
      state.prompts.push(clone(request));
      return state.ask(request);
    } },
  };
  const bridge = {
    status: async () => {
      state.events.push("status");
      state.statusCalls += 1;
      return { enabled: true, running: true, connected: true, accepting: true, protocol: 1, pluginVersion: "0.3.0" };
    },
    execute: async (op, args) => {
      state.events.push(op);
      state.calls.push({ op, args: clone(args) });
      const target = kinds.find((candidate) => candidate.op === op);
      assert.ok(target, `Unexpected bridge operation ${op}`);
      const row = state.rows.get(args[target.idKey]);
      assert.ok(row, "The exact deletion target must exist");
      if (args.confirmTitle !== row.title) throw new SpError("SP_CONFIRMATION_STALE", "The current title must still match");
      assert.equal(args[target.flag], true);
      state.writes.push({ op, id: row.id });
      state.rows.delete(row.id);
      return { id: row.id, deleted: true, ...(target.kind === "counter" ? { removedTrackedDays: 3 } : {}) };
    },
  };
  const options = {
    bridge, ok: (data) => ({ ok: true, ...data }),
    guard: (work) => async (args, hostContext) => {
      state.guardArgs = args;
      try { return await work(args, hostContext); }
      catch (error) {
        state.errors.push(error);
        return { ok: false, code: error.code, message: error.message, ...(error.outcomeUnknown === true ? { outcomeUnknown: true } : {}) };
      }
    },
  };
  await registerStructureTools(sdk, options);
  await registerExtendedTools(sdk, options);
  return { sdk, state, tools, call: (target, input = inputFor(target)) => tools.get(target.tool).execute(input) };
}

function assertRefused(f, result, code) {
  assert.equal(result.ok, false);
  assert.equal(result.code, code);
  assert.equal(result.outcomeUnknown, undefined, "A refused dialog did not dispatch a write");
  assert.equal(f.state.calls.length, 0);
  assert.equal(f.state.statusCalls, 0, "A denied counter deletion must not even inspect bridge status");
  assert.equal(f.state.writes.length, 0);
  assert.equal(f.state.rows.size, kinds.length);
}

for (const target of kinds) {
  test(`${target.kind}: exact confirmed action authorizes only the prompted target and consequences`, async () => {
    const f = await setup();
    f.state.ask = async () => {
      assert.equal(f.state.calls.length, 0);
      assert.equal(f.state.statusCalls, 0);
      return { action: "confirmed" };
    };
    const input = Object.freeze(inputFor(target));
    const before = clone(input);
    const result = await f.call(target, input);
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.result.id, target.id);
    assert.deepEqual(input, before, "Host-owned invocation input must not be modified");
    assert.equal(f.state.prompts.length, 1);
    const prompt = f.state.prompts[0];
    assert.deepEqual(Object.keys(prompt).sort(), ["message", "sessionPath", "timeoutMs", "title"]);
    assert.equal(prompt.sessionPath, context.sessionPath);
    assert.equal(prompt.timeoutMs, 120000);
    assert.ok(prompt.title.length > 0);
    assert.ok(prompt.message.includes(target.id));
    assert.ok(prompt.message.includes(JSON.stringify(target.title)), "Legacy outer spaces must be shown verbatim");
    assert.match(prompt.message, /不可撤销|irreversible|cannot be undone/i);
    if (target.kind === "project") {
      assert.match(prompt.message, /级联|cascade/i);
      assert.match(prompt.message, /归档|archiv/i);
      assert.match(prompt.message, /任务|task/i);
      assert.match(prompt.message, /笔记|note/i);
      assert.match(prompt.message, /重复|repeat/i);
    } else assert.match(prompt.message, /全部.*历史|all.*history/i);
    const { action, ...body } = businessArgs(target);
    assert.deepEqual(f.state.calls, [{ op: target.op, args: body }]);
    assert.deepEqual(f.state.writes, [{ op: target.op, id: target.id }]);
    assert.equal(f.state.events[0], "ask");
    assert.equal(Object.hasOwn(f.state.guardArgs, "context"), false);
    assert.equal(JSON.stringify({ calls: f.state.calls, result, errors: f.state.errors }).includes(token), false);
    assert.equal(JSON.stringify({ calls: f.state.calls, result }).includes(context.sessionPath), false);
  });

  test(`${target.kind}: denial, dismissal, timeout, abort and malformed answers fail closed`, async (t) => {
    for (const [label, answer] of [
      ["rejected", { action: "rejected" }], ["cancelled", { action: "cancelled" }],
      ["timeout", { action: "timeout" }], ["timed out", { action: "timed_out" }],
      ["aborted", { action: "aborted" }], ["unknown", { action: "unknown" }],
      ["null", null], ["absent", undefined], ["empty", {}], ["array", [{ action: "confirmed" }]],
      ["string", "confirmed"], ["boolean", true], ["flag", { confirmed: true }],
      ["uppercase", { action: "CONFIRMED" }], ["padded", { action: "confirmed " }],
    ]) await t.test(label, async () => {
      const f = await setup();
      f.state.ask = async () => answer;
      assertRefused(f, await f.call(target), "SP_DELETE_CANCELLED");
      assert.equal(f.state.prompts.length, 1);
    });
  });

  test(`${target.kind}: unavailable trusted session or host ask never dispatches deletion`, async (t) => {
    for (const [label, hostContext] of [
      ["missing", undefined], ["null", null], ["empty", {}], ["empty session", { sessionPath: "" }],
      ["blank session", { sessionPath: " \t " }], ["nonstring session", { sessionPath: 123 }],
    ]) await t.test(label, async () => {
      const f = await setup();
      assertRefused(f, await f.call(target, { ...businessArgs(target), context: hostContext }), "SP_DELETE_CONFIRMATION_UNAVAILABLE");
      assert.equal(f.state.prompts.length, 0);
    });
    for (const [label, interaction] of [["missing ask", undefined], ["nonfunction ask", { ask: true }]]) {
      await t.test(label, async () => {
        const f = await setup();
        f.sdk.userInteraction = interaction;
        assertRefused(f, await f.call(target), "SP_DELETE_CONFIRMATION_UNAVAILABLE");
        assert.equal(f.state.prompts.length, 0);
      });
    }
  });

  test(`${target.kind}: thrown host errors are sanitized and never imply an uncertain write`, async () => {
    const f = await setup();
    f.state.ask = async () => { throw Object.assign(new Error(`Host failure contains ${token}`), { code: token, outcomeUnknown: true }); };
    const result = await f.call(target);
    assertRefused(f, result, "SP_DELETE_CONFIRMATION_UNAVAILABLE");
    assert.equal(JSON.stringify(result).includes(token), false);
    assert.ok(f.state.errors[0] instanceof SpError);
    assert.equal(f.state.errors[0].message.includes(token), false);
    assert.equal(f.state.errors[0].outcomeUnknown, undefined);
  });

  test(`${target.kind}: validation and forged top-level approval fields fail before the dialog`, async (t) => {
    const valid = businessArgs(target);
    const withoutFlag = { ...valid }; delete withoutFlag[target.flag];
    const withoutTitle = { ...valid }; delete withoutTitle.confirmTitle;
    for (const [label, args] of [
      ["missing flag", withoutFlag], ["false flag", { ...valid, [target.flag]: false }],
      ["string flag", { ...valid, [target.flag]: "true" }], ["missing title", withoutTitle],
      ["blank title", { ...valid, confirmTitle: " " }], ["invalid id", { ...valid, [target.idKey]: "../other" }],
      ["forged session", { ...valid, sessionPath: context.sessionPath }],
      ["forged flag", { ...valid, confirmed: true }], ["forged action", { ...valid, confirmation: { action: "confirmed" } }],
      ["forged token", { ...valid, callToken: token }],
    ]) await t.test(label, async () => {
      const f = await setup();
      assertRefused(f, await f.call(target, { ...args, context }), "SP_BAD_INPUT");
      assert.equal(f.state.prompts.length, 0);
    });
  });

  test(`${target.kind}: mutating handler args while confirmation waits cannot redirect approval`, async () => {
    const f = await setup();
    let release, entered;
    const pending = new Promise((resolve) => { release = resolve; });
    const shown = new Promise((resolve) => { entered = resolve; });
    f.state.ask = async () => { entered(); return pending; };
    const input = inputFor(target);
    const resultPending = f.call(target, input);
    await shown;
    const otherId = "other-target";
    f.state.rows.set(otherId, { id: otherId, title: "Other target" });
    Object.assign(input, { [target.idKey]: otherId, confirmTitle: "Other target", [target.flag]: false });
    Object.assign(f.state.guardArgs, { [target.idKey]: otherId, confirmTitle: "Other target", [target.flag]: false });
    release({ action: "confirmed" });
    const result = await resultPending;
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(result.result.id, target.id);
    const { action, ...originalBody } = businessArgs(target);
    assert.deepEqual(f.state.calls, [{ op: target.op, args: originalBody }]);
    assert.equal(f.state.rows.has(target.id), false);
    assert.equal(f.state.rows.has(otherId), true);
    assert.ok(f.state.prompts[0].message.includes(target.id));
    assert.equal(f.state.prompts[0].message.includes(otherId), false);
  });

  test(`${target.kind}: host approval retains the downstream current-title check`, async () => {
    const f = await setup();
    f.state.ask = async () => {
      f.state.rows.get(target.id).title = "Renamed while the prompt was open";
      return { action: "confirmed" };
    };
    const result = await f.call(target);
    assert.equal(result.ok, false);
    assert.equal(result.code, "SP_CONFIRMATION_STALE");
    assert.equal(result.outcomeUnknown, undefined);
    assert.equal(f.state.prompts.length, 1);
    assert.equal(f.state.calls.length, 1);
    assert.equal(f.state.calls[0].args.confirmTitle, target.title);
    assert.equal(f.state.writes.length, 0);
    assert.equal(f.state.rows.has(target.id), true);
  });
}
