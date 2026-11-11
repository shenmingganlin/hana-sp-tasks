// Synthetic storage and SP state; only temporary loopback servers and App data.
import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBridgeClient } from "../../sp-tasks/lib/bridge-client.js";
import { createBridgeServer } from "../../sp-tasks/runtime/bridge.mjs";
import { createCommandExecutor } from "../../sp-hana-bridge/src/companion.mjs";
import { registerStructureTools } from "../../sp-tasks/lib/structure-tools.js";

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const auth = { protocol: 1, enabled: true, controlToken: "c".repeat(43), pluginToken: "p".repeat(43) };

for (const staleRead of [false, true]) {
  test(`T01 public disable blocks registered tag creation after ${staleRead ? "a late warm-cache storage read" : "an uncontended save"}`, { timeout: 10000 }, async (t) => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "hana-expanded-transport-"));
    const options = { ...auth, port: 0, executeTimeoutMs: 2000, leaseMs: 5000, holdMs: 500 };
    let service = await createBridgeServer(options);
    const port = service.port, origin = `http://127.0.0.1:${port}`;
    const info = () => ({ runtimeId: "synthetic-runtime", state: "ready", profile: "native", service: { id: "sp-bridge", state: "ready", port } });
    let current = info(), persisted = structuredClone(auth), gateSave = false, gateRead = false;
    const saveEntered = deferred(), saveRelease = deferred(), readEntered = deferred(), readRelease = deferred();
    const events = [], tools = {}, state = { tags: {} };
    let starts = 0, writes = 0;
    const execute = createCommandExecutor({
      getAppState: async () => structuredClone(state),
      addTag: async (input) => {
        writes++;
        events.push("SP-write");
        state.tags.synthetic = { id: "synthetic", taskIds: [], ...input };
        return "synthetic";
      },
    });
    t.after(async () => {
      readRelease.resolve(); saveRelease.resolve();
      await service.close();
      await rm(dataDir, { recursive: true, force: true });
    });
    const post = async (route, body, plugin = false) => {
      const response = await fetch(origin + route, {
        method: "POST", headers: { Authorization: `Bearer ${plugin ? auth.pluginToken : auth.controlToken}`, "Content-Type": "application/json" },
        body: JSON.stringify(body), signal: AbortSignal.timeout(5000),
      });
      return { status: response.status, body: await response.json() };
    };
    const poll = () => post("/plugin/poll", { clientId: "synthetic-plugin", version: "0.8.0", protocol: 1, wait: true }, true);
    const sdk = {
      dataDir,
      tools: { register: async (definition) => { tools[definition.name] = definition; } },
      storage: { global: {
        get: async () => {
          const snapshot = structuredClone(persisted);
          if (gateRead) { gateRead = false; readEntered.resolve(); await readRelease.promise; }
          return snapshot;
        },
        set: async (_key, value) => {
          if (gateSave) { gateSave = false; saveEntered.resolve(); await saveRelease.promise; }
          persisted = structuredClone(value);
          events.push("persist-false");
        },
      } },
      runtime: {
        list: async () => current ? [current] : [], get: async () => current,
        start: async () => {
          starts++; events.push("runtime-start");
          service = await createBridgeServer({ ...options, port });
          return (current = info());
        },
        stop: async () => {
          events.push("stop-called");
          assert.equal(service.status().accepting, false, "The cancellation ACK must precede the host stop");
          await service.close(); current = null; events.push("stop-complete");
          return { runtimeId: "synthetic-runtime", state: "stopped" };
        },
        fetch: async (_id, route, init) => {
          const pending = fetch(origin + route, { ...init, signal: AbortSignal.timeout(5000) });
          // A synthetic SP collects and executes any tag write actually sent by the registered tool.
          if (route === "/internal/execute") {
            const collected = await poll();
            assert.equal(collected.status, 200);
            const command = collected.body.data.command;
            assert.ok(command, "An incorrectly restarted runtime must expose its real write");
            const result = await execute(command.op, command.args, () => Date.now() >= command.expiresAt);
            assert.equal(result.ok, true);
            assert.equal((await post("/plugin/result", { clientId: "synthetic-plugin", id: command.id, result }, true)).body.data.accepted, true);
          }
          const response = await pending;
          if (route === "/internal/disable") {
            assert.equal((await response.clone().json()).data.disabled, true);
            events.push("disable-ACK");
          }
          return response;
        },
      },
    };
    const client = createBridgeClient(sdk, { port });
    assert.equal((await client.restore()).running, true, "Exercise the normal restored, warm-cache lifecycle");
    await registerStructureTools(sdk, { bridge: client, guard: (fn) => fn, ok: (value) => value });

    // Keep an actual delivered command pending so the public disable must cancel it.
    const pendingRead = post("/internal/execute", { op: "tags.list", args: {} });
    assert.equal((await poll()).body.data.command.op, "tags.list");
    let lateStatus;
    if (staleRead) gateSave = true;
    const disabling = client.disable();
    if (staleRead) {
      await saveEntered.promise;
      gateRead = true;
      lateStatus = client.status();
      await readEntered.promise;
      saveRelease.resolve();
    }
    const disabled = await disabling;
    events.push("public-disable-complete");
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.running, false);
    assert.equal(current, null);
    assert.equal(persisted.enabled, false);
    assert.equal((await pendingRead).body.error.code, "SP_BRIDGE_STOPPED");
    assert.deepEqual(events, ["persist-false", "disable-ACK", "stop-called", "stop-complete", "public-disable-complete"]);
    if (staleRead) { readRelease.resolve(); await lateStatus; }

    const outcome = await tools.sp_tasks_tags.execute({ action: "create", title: "Synthetic after disable" }).then(
      (result) => ({ result }), (error) => ({ code: error.code }),
    );
    assert.equal(starts, 0, "A completed public disable must not be undone by an older storage read");
    assert.equal(writes, 0);
    assert.deepEqual(state.tags, {});
    assert.deepEqual(outcome, { code: "SP_BRIDGE_NOT_PAIRED" });
    assert.equal((await client.status()).enabled, false);
    if (lateStatus) assert.equal((await lateStatus).enabled, false);
    assert.equal(persisted.enabled, false);
  });
}
