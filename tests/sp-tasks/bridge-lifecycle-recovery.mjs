// Real bridge client/supervisor; only synthetic SDK calls and an isolated temporary data directory.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBridgeClient } from "../../sp-tasks/lib/bridge-client.js";

const auth = { protocol: 1, enabled: true, controlToken: "c".repeat(43), pluginToken: "p".repeat(43) };
const response = (data) => new Response(JSON.stringify({ ok: true, data }));
const active = (item) => ["ready", "starting", "stopping"].includes(item.state);
const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };

// The real stop budget is 16 seconds. Drive that clock only for fixtures whose
// host deliberately never exits; later recovery still runs with normal clocks.
async function expectStopTimeout(t, f, operation) {
  const entered = deferred(), stop = f.sdk.runtime.stop;
  f.sdk.runtime.stop = async (...args) => {
    const result = await stop(...args);
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    entered.resolve();
    return result;
  };
  try {
    const pending = operation();
    const rejected = assert.rejects(pending, { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
    await Promise.race([entered.promise, pending.then(() => assert.fail("Expected the host stop to be called"))]);
    t.mock.timers.tick(16001);
    await rejected;
  } finally {
    f.sdk.runtime.stop = stop;
    t.mock.timers.reset();
  }
}

async function fixture(t, { paired = true, isolated = false } = {}) {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), "hana-bridge-lifecycle-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let saved = paired ? structuredClone(auth) : null, current, sequence = 0, startState = "ready", loseWrite = false;
  const records = new Map(), starts = [], fetches = [], delivered = [], stops = [];
  function install({ profile = "native", state = "ready", ageMs = 0 } = {}) {
    if (current && active(current)) { current.state = "exited"; current.service.state = "unavailable"; }
    current = { runtimeId: `synthetic-${++sequence}`, runtime: "node", state, profile,
      startedAt: new Date(Date.now() - ageMs).toISOString(), enforcement: profile === "native" ? "full" : "none",
      backend: "synthetic", network: "external", logBytes: 0, logTruncated: false,
      service: { id: "sp-bridge", port: 3877, state: state === "ready" ? "ready" : "pending" } };
    records.set(current.runtimeId, current);
    return structuredClone(current);
  }
  if (paired) install({ profile: isolated ? "local-machine" : "native" });
  const sdk = { dataDir,
    storage: { global: { get: async () => structuredClone(saved), set: async (_key, value) => { saved = structuredClone(value); } } },
    runtime: {
      list: async () => structuredClone([...records.values()]),
      get: async (id) => structuredClone(records.get(id) ?? null),
      stop: async (id) => {
        stops.push(id);
        const item = records.get(id);
        assert.equal(item?.service.id, "sp-bridge");
        item.state = "stopping"; item.service.state = "unavailable";
        return structuredClone(item);
      },
      start: async (input) => {
        assert.equal([...records.values()].some(active), false, "Never replace an unconfirmed runtime");
        starts.push(structuredClone(input));
        return install({ profile: input.profile, state: startState });
      },
      fetch: async (id, route, init) => {
        fetches.push({ id, route });
        const item = records.get(id);
        if (item?.state !== "ready" || item.service.state !== "ready") {
          throw Object.assign(new Error("Synthetic runtime is not ready"), { code: "APP_RUNTIME_NOT_READY" });
        }
        assert.equal(init.headers.Authorization, `Bearer ${saved.controlToken}`);
        if (route === "/internal/status") return response({ protocol: 1, accepting: true, connected: false, pluginVersion: null, lastSeen: null });
        assert.equal(route, "/internal/execute");
        const command = JSON.parse(init.body);
        delivered.push({ id, ...command });
        if (loseWrite) { loseWrite = false; throw new Error("Synthetic committed write lost its response"); }
        return response({ tag: { id: "synthetic-tag", title: command.args.title }, created: true });
      },
    },
  };
  return { sdk, starts, fetches, delivered, stops, install,
    client: createBridgeClient(sdk, { isolated, readyTimeoutMs: 1, startLimitMs: 1000 }),
    saved: () => structuredClone(saved), current: () => structuredClone(current),
    finishStop: (state = "stopped") => { current.state = state; current.service.state = "unavailable"; },
    markReady: () => { current.state = "ready"; current.service.state = "ready"; },
    slowStart: () => { startState = "starting"; }, loseNextWrite: () => { loseWrite = true; },
  };
}

for (const stopPath of ["profile switch", "restore mismatched profile", "restore expired start"]) {
  test(`a delayed stop during ${stopPath} never leaves the old live runtime reusable`, async (t) => {
    const f = await fixture(t);
    await f.client.restore();
    const cachedId = f.current().runtimeId;
    if (stopPath === "restore mismatched profile") f.install({ profile: "local-machine" });
    if (stopPath === "restore expired start") f.install({ state: "starting", ageMs: 2000 });
    const stoppingId = f.current().runtimeId;
    await expectStopTimeout(t, f, () => stopPath === "profile switch" ? f.client.setIsolated(true) : f.client.restore());
    assert.deepEqual(f.stops, [stoppingId]);
    await assert.rejects(f.client.execute("tags.create", { title: "Blocked" }), { code: "SP_BRIDGE_STOP_UNCONFIRMED" });
    assert.equal(f.delivered.length, 0);
    assert.equal(f.starts.length, 0);
    f.finishStop();
    assert.equal((await f.client.status()).running, false);
    assert.deepEqual(await f.client.execute("tags.create", { title: "Recovered" }),
      { tag: { id: "synthetic-tag", title: "Recovered" }, created: true });
    assert.equal(f.starts.length, 1);
    assert.equal(f.starts[0].profile, "native", "An unsuccessful switch does not change the desired profile");
    assert.equal(f.delivered.length, 1);
    assert.equal(f.delivered[0].id, f.current().runtimeId);
    assert.equal(f.fetches.some((call) => call.id === cachedId && call.route === "/internal/execute"), false);
    assert.deepEqual(f.saved(), auth, "Recovery must not rotate pairing credentials");
  });
}

test("a lost write result after delayed-stop recovery is not replayed", async (t) => {
  const f = await fixture(t);
  await f.client.restore();
  await expectStopTimeout(t, f, () => f.client.setIsolated(true));
  f.finishStop();
  await f.client.status();
  f.loseNextWrite();
  await assert.rejects(f.client.execute("tags.create", { title: "Applied once" }),
    (error) => error.code === "SP_BRIDGE_ERROR" && error.outcomeUnknown === true);
  assert.equal(f.starts.length, 1);
  assert.equal(f.delivered.length, 1);
  assert.equal(f.fetches.filter((call) => call.route === "/internal/execute").length, 1);
});

test("status invalidates a cached runtime after observing a ready replacement", async (t) => {
  const f = await fixture(t);
  await f.client.restore();
  const oldId = f.current().runtimeId;
  const replacement = f.install();
  assert.equal((await f.client.status()).running, true);
  const before = f.fetches.length;
  const result = await f.client.execute("tags.create", { title: "Replacement" });
  assert.equal(result.tag.title, "Replacement");
  assert.deepEqual(f.delivered.map((item) => item.id), [replacement.runtimeId]);
  assert.equal(f.fetches.slice(before).some((item) => item.id === oldId), false);
  assert.equal(f.starts.length, 0, "Adopt the verified replacement instead of creating another runtime");
});

test("status invalidates a cached runtime after observing its exit", async (t) => {
  const f = await fixture(t);
  await f.client.restore();
  const oldId = f.current().runtimeId;
  f.finishStop("exited");
  assert.equal((await f.client.status()).running, false);
  const before = f.fetches.length;
  await f.client.execute("tags.create", { title: "Restarted" });
  assert.equal(f.starts.length, 1);
  assert.equal(f.delivered.length, 1);
  assert.notEqual(f.delivered[0].id, oldId);
  assert.equal(f.fetches.slice(before).some((item) => item.id === oldId), false);
});

test("status invalidates a cached runtime that is now stopping", async (t) => {
  const f = await fixture(t);
  await f.client.restore();
  f.finishStop("stopping");
  const status = await f.client.status();
  assert.equal(status.stopping, true);
  const before = f.fetches.length;
  await assert.rejects(f.client.execute("tags.create", { title: "Must not enter a stopping runtime" }),
    { code: "SP_BRIDGE_STOPPING" });
  assert.equal(f.fetches.slice(before).some((item) => item.route === "/internal/execute"), false);
  assert.equal(f.delivered.length, 0);
  assert.equal(f.starts.length, 0);
});

test("status invalidates a cached runtime that has stopped accepting commands", async (t) => {
  const f = await fixture(t);
  await f.client.restore();
  const fetch = f.sdk.runtime.fetch;
  f.sdk.runtime.fetch = async (id, route, init) => route === "/internal/status"
    ? response({ protocol: 1, accepting: false, connected: false, pluginVersion: null, lastSeen: null })
    : fetch(id, route, init);
  assert.equal((await f.client.status()).accepting, false);
  const before = f.fetches.length;
  await assert.rejects(f.client.execute("tags.create", { title: "Must not enter a quiesced runtime" }),
    { code: "SP_BRIDGE_STOPPING" });
  assert.equal(f.fetches.slice(before).some((item) => item.route === "/internal/execute"), false);
  assert.equal(f.delivered.length, 0);
});

test("a late status result cannot invalidate a newer live cache recovered by an operation", async (t) => {
  const f = await fixture(t);
  await f.client.restore();
  const oldId = f.current().runtimeId;
  const entered = deferred(), release = deferred();
  const fetch = f.sdk.runtime.fetch;
  let held = false;
  f.sdk.runtime.fetch = async (id, route, init) => {
    const reply = await fetch(id, route, init);
    if (!held && id === oldId && route === "/internal/status") {
      held = true; entered.resolve(); await release.promise;
    }
    return reply;
  };
  const pending = f.client.status();
  await entered.promise;
  const replacement = f.install();
  try {
    await f.client.execute("tags.list");
  } finally { release.resolve(); }
  await pending;
  const before = f.fetches.length;
  await f.client.execute("tags.create", { title: "New cache retained" });
  assert.deepEqual(f.fetches.slice(before), [{ id: replacement.runtimeId, route: "/internal/execute" }],
    "A delayed status read must not make the next command re-verify a newer cache");
});

test("a lost write after status detects a replacement is delivered once and never replayed", async (t) => {
  const f = await fixture(t);
  await f.client.restore();
  const oldId = f.current().runtimeId;
  const replacement = f.install();
  await f.client.status();
  f.loseNextWrite();
  const before = f.fetches.length;
  await assert.rejects(f.client.execute("tags.create", { title: "Applied once" }),
    (error) => error.code === "SP_BRIDGE_ERROR" && error.outcomeUnknown === true);
  assert.deepEqual(f.delivered.map((item) => item.id), [replacement.runtimeId]);
  const attempts = f.fetches.slice(before).filter((item) => item.route === "/internal/execute");
  assert.deepEqual(attempts, [{ id: replacement.runtimeId, route: "/internal/execute" }]);
  assert.notEqual(attempts[0].id, oldId);
});

test("one pairing request returns the saved code while a cold start is still pending", async (t) => {
  const f = await fixture(t, { paired: false });
  f.slowStart();
  const paired = await f.client.pair();
  assert.equal(paired.pending, true);
  assert.equal(paired.status.running, false);
  assert.equal(paired.status.runtimeState, "starting");
  assert.equal(paired.status.transitioning, undefined);
  assert.equal(paired.status.error.code, "SP_BRIDGE_STARTING");
  const payload = JSON.parse(Buffer.from(paired.pairingCode.slice("HANA-SP1.".length), "base64url"));
  assert.deepEqual(payload, { protocol: 1, url: "http://127.0.0.1:3877", token: f.saved().pluginToken });
  assert.notEqual(payload.token, f.saved().controlToken);
  const saved = f.saved();
  assert.equal(f.starts.length, 1);
  f.markReady();
  const ready = await f.client.status();
  assert.equal(ready.running, true);
  assert.equal(ready.error, undefined);
  assert.equal(f.starts.length, 1, "Read-only waiting must adopt the original process");
  assert.deepEqual(f.saved(), saved);
});

test("repeated pending pairing reuses the original process and credentials", async (t) => {
  const f = await fixture(t);
  f.finishStop(); f.slowStart();
  const first = await f.client.pair();
  const second = await f.client.pair();
  assert.equal(first.pending, true);
  assert.equal(second.pending, true);
  assert.equal(second.pairingCode, first.pairingCode);
  assert.equal(f.starts.length, 1);
  assert.deepEqual(f.saved(), auth);
});

for (const isolated of [false, true]) {
  test(`a generic sandbox failure does not diagnose native identity in ${isolated ? "local-machine" : "native"} mode`, async (t) => {
    const f = await fixture(t, { paired: false, isolated });
    f.sdk.runtime.start = async () => { throw Object.assign(new Error("private-error-sentinel"), { code: "APP_RUNTIME_SANDBOX_UNAVAILABLE" }); };
    await assert.rejects(f.client.pair(), (error) => {
      assert.equal(error.code, "APP_RUNTIME_SANDBOX_UNAVAILABLE");
      assert.doesNotMatch(error.message, /native|管理员|初始化|private-error-sentinel/i);
      return true;
    });
    const status = await f.client.status();
    assert.equal(status.running, false);
    assert.equal(status.error.code, "APP_RUNTIME_SANDBOX_UNAVAILABLE");
    assert.doesNotMatch(status.error.message, /native|管理员|初始化|private-error-sentinel/i);
  });
}

test("local-machine denial names its own runtime grant rather than native", async (t) => {
  const f = await fixture(t, { paired: false, isolated: true });
  f.sdk.runtime.start = async () => { throw Object.assign(new Error("private-error-sentinel"), { code: "APP_RUNTIME_LOCAL_MACHINE_DENIED" }); };
  await assert.rejects(f.client.pair(), (error) => {
    assert.equal(error.code, "APP_RUNTIME_LOCAL_MACHINE_DENIED");
    assert.match(error.message, /runtime\.local-machine/);
    assert.doesNotMatch(error.message, /runtime\.native|初始化|private-error-sentinel/);
    return true;
  });
});

test("an explicit native identity failure still explains the initialization requirement", async (t) => {
  const f = await fixture(t, { paired: false });
  f.sdk.runtime.start = async () => { throw Object.assign(new Error("private-error-sentinel"), { code: "APP_RUNTIME_NATIVE_IDENTITY_NOT_READY" }); };
  await assert.rejects(f.client.pair(), (error) => error.code === "APP_RUNTIME_NATIVE_IDENTITY_NOT_READY" &&
    /初始化 native sandbox 身份/.test(error.message) && !error.message.includes("private-error-sentinel"));
});
