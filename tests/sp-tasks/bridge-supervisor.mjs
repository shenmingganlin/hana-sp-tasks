import assert from "node:assert/strict";
import test from "node:test";
import { createBridgeSupervisor } from "../../sp-tasks/lib/bridge-supervisor.js";

const drain = async () => { for (let turn = 0; turn < 20; turn++) await Promise.resolve(); };

test("an exited runtime confirms a stop and permits later operations", async () => {
  const item = { runtimeId: "synthetic-1", state: "ready", service: { id: "sp-bridge" } };
  const supervisor = createBridgeSupervisor({
    stop: async () => { item.state = "exited"; return item; },
    get: async () => item, list: async () => [item],
  });
  await supervisor.stopOwned(item);
  assert.equal(await supervisor.operation(async () => "recovered"), "recovered");
});

test("the first stop waits for the host's asynchronous exit instead of requiring a retry", async () => {
  const item = { runtimeId: "synthetic-1", state: "ready", service: { id: "sp-bridge" } };
  let stopped = 0, sawStopping = false;
  const supervisor = createBridgeSupervisor({
    stop: async () => {
      stopped++;
      item.state = "stopping";
      setTimeout(() => { item.state = "exited"; }, 10);
      return structuredClone(item);
    },
    get: async () => { sawStopping ||= item.state === "stopping"; return structuredClone(item); },
    list: async () => [structuredClone(item)],
  }, { stopTimeoutMs: 500 });
  await supervisor.stopOwned(item);
  assert.equal(sawStopping, true, "The host acknowledged stop before its exit event");
  assert.equal(stopped, 1, "Wait for that stop, do not issue it again");
  assert.equal(item.state, "exited");
  assert.equal(await supervisor.operation(async () => "ready for the replacement"), "ready for the replacement");
});

test("stop waits until both host views agree even when get reaches terminal first", async () => {
  const item = { runtimeId: "synthetic-1", state: "ready", service: { id: "sp-bridge" } };
  let listedState = "ready", observedPendingList = false;
  const supervisor = createBridgeSupervisor({
    stop: async () => {
      item.state = "exited";
      listedState = "stopping";
      setTimeout(() => { listedState = "exited"; }, 10);
      return structuredClone(item);
    },
    get: async () => structuredClone(item),
    list: async () => {
      observedPendingList ||= listedState === "stopping";
      return [{ ...structuredClone(item), state: listedState }];
    },
  }, { stopTimeoutMs: 500 });
  await supervisor.stopOwned(item);
  assert.equal(observedPendingList, true);
  assert.equal(listedState, "exited", "A terminal get must not override an active list record");
  assert.equal(supervisor.isBlocked(), false);
});

test("a terminal list cannot release a still-stopping get record", async () => {
  const item = { runtimeId: "synthetic-1", state: "ready", service: { id: "sp-bridge" } };
  let sawPendingGet = false;
  const supervisor = createBridgeSupervisor({
    stop: async () => {
      item.state = "stopping";
      setTimeout(() => { item.state = "stopped"; }, 10);
      return structuredClone(item);
    },
    get: async () => { sawPendingGet ||= item.state === "stopping"; return structuredClone(item); },
    list: async () => [{ ...structuredClone(item), state: "stopped" }],
  }, { stopTimeoutMs: 500 });
  const stopping = supervisor.stopOwned(item);
  await assert.rejects(supervisor.operation(async () => "must remain blocked"), { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
  await stopping;
  assert.equal(sawPendingGet, true);
  assert.equal(item.state, "stopped");
  assert.equal(supervisor.isBlocked(), false);
});

test("stop and unresponsive confirmation share one deadline", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const current = { runtimeId: "synthetic-1", state: "ready", service: { id: "sp-bridge" } };
  const start = Date.now();
  let reads = 0, settled = false;
  const supervisor = createBridgeSupervisor({
    stop: () => new Promise((resolve) => setTimeout(() => resolve({ ...current, state: "stopping" }), 80)),
    get: () => { reads++; return new Promise(() => {}); },
    list: () => new Promise(() => {}),
  }, { stopTimeoutMs: 100 });
  const result = supervisor.stopOwned(current).then(() => { settled = true; return null; }, (error) => { settled = true; return error; });
  await drain();
  t.mock.timers.tick(80); await drain();
  assert.equal(reads, 1);
  assert.equal(settled, false);
  t.mock.timers.tick(20); await drain();
  assert.equal(settled, true, "Confirmation cannot receive a fresh timeout after stop used the budget");
  assert.equal((await result).code, "SP_BRIDGE_STOP_UNCONFIRMED");
  assert.equal(Date.now() - start, 100);
  assert.equal(supervisor.isBlocked(), true);
  await assert.rejects(supervisor.operation(async () => "must remain blocked"), { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
});

test("polling never renews the stop budget or makes late checks after timeout", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"] });
  const current = { runtimeId: "synthetic-1", state: "stopping", service: { id: "sp-bridge" } };
  let reads = 0, settled = false;
  const supervisor = createBridgeSupervisor({
    stop: async () => structuredClone(current),
    get: async () => { reads++; return structuredClone(current); },
    list: async () => [structuredClone(current)],
  }, { stopTimeoutMs: 100 });
  const result = supervisor.stopOwned(current).then(() => { settled = true; return null; }, (error) => { settled = true; return error; });
  await drain();
  assert.equal(reads, 1);
  t.mock.timers.tick(80); await drain();
  assert.equal(reads, 2);
  t.mock.timers.tick(20); await drain();
  assert.equal(settled, true);
  assert.equal((await result).code, "SP_BRIDGE_STOP_UNCONFIRMED");
  t.mock.timers.tick(1000); await drain();
  assert.equal(reads, 2, "A failed stop must not keep polling in the background");
  assert.equal(supervisor.isBlocked(), true);
});

test("a rejected host stop does not poll or open the execution gate", async () => {
  let reads = 0;
  const supervisor = createBridgeSupervisor({
    stop: async () => { throw new Error("synthetic host rejection"); },
    get: async () => { reads++; return null; }, list: async () => [],
  });
  await assert.rejects(supervisor.stopOwned({ runtimeId: "synthetic-1", service: { id: "sp-bridge" } }), { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
  assert.equal(reads, 0);
  assert.equal(supervisor.isBlocked(), true);
});

test("an unfamiliar state in either host view never counts as terminal", async () => {
  for (const view of ["get", "list"]) {
    const unknown = { runtimeId: "synthetic-1", state: "pausing", service: { id: "sp-bridge" } };
    const supervisor = createBridgeSupervisor({
      stop: async () => unknown,
      get: async () => view === "get" ? unknown : null,
      list: async () => view === "list" ? [unknown] : [],
    });
    await assert.rejects(supervisor.stopOwned(unknown), { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
    assert.equal(supervisor.isBlocked(), true);
  }
});

test("a delayed exited record releases an unconfirmed stop on recheck", async () => {
  const item = { runtimeId: "synthetic-1", state: "ready", service: { id: "sp-bridge" } };
  const supervisor = createBridgeSupervisor({
    stop: async () => { item.state = "stopping"; return item; },
    get: async () => item, list: async () => [item],
  }, { stopTimeoutMs: 20 });
  await assert.rejects(supervisor.stopOwned(item), { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
  await assert.rejects(supervisor.operation(async () => "unexpected"), { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
  item.state = "exited";
  await supervisor.confirmStopped();
  assert.equal(await supervisor.operation(async () => "recovered"), "recovered");
});

test("an unfamiliar host runtime state never confirms a stop", async () => {
  const item = { runtimeId: "synthetic-1", state: "pausing", service: { id: "sp-bridge" } };
  const supervisor = createBridgeSupervisor({ stop: async () => item, get: async () => item, list: async () => [item] });
  await assert.rejects(supervisor.stopOwned(item), { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
  await assert.rejects(supervisor.confirmStopped(), { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
  await assert.rejects(supervisor.operation(async () => "unexpected"), { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
});

test("a runtime owned by another service is never stopped", async () => {
  let stops = 0;
  const supervisor = createBridgeSupervisor({ stop: async () => { stops++; } });
  await assert.rejects(supervisor.stopOwned({ runtimeId: "other-1", state: "ready", service: { id: "other-service" } }),
    { code: "SP_BRIDGE_RUNTIME_CONFLICT" });
  assert.equal(stops, 0);
});

test("an unanswered host stop times out and keeps the execution gate closed", async () => {
  const supervisor = createBridgeSupervisor({
    stop: () => new Promise(() => {}), get: async () => null, list: async () => [],
  }, { stopTimeoutMs: 20 });
  const bounded = Promise.race([supervisor.stopOwned({ runtimeId: "synthetic-1", service: { id: "sp-bridge" } }),
    new Promise((_, reject) => setTimeout(() => reject(Object.assign(new Error("Host call still pending"), { code: "TEST_HOST_CALL_TIMEOUT" })), 70))]);
  await assert.rejects(bounded, { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
  await assert.rejects(supervisor.operation(async () => "unexpected execution"),
    { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
});

test("a timed-out transition cannot stop a runtime with an unfinished operation", async () => {
  let release; const hold = new Promise((resolve) => { release = resolve; });
  let stopped = 0;
  const supervisor = createBridgeSupervisor({ list: async () => [], get: async () => null,
    stop: async () => { stopped++; } }, { transitionWaitMs: 20 });
  const running = supervisor.operation(() => hold);
  try {
    await assert.rejects(supervisor.transition(() => supervisor.stopOwned({
      runtimeId: "synthetic-1", service: { id: "sp-bridge" } })), { code: "SP_BRIDGE_TRANSITIONING" });
    assert.equal(stopped, 0);
  } finally { release(); await running; }
});
