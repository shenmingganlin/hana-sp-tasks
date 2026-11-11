// All data, credentials and file metadata are synthetic. No real SP or files are read.
import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createBridgeServer } from "../../sp-tasks/runtime/bridge.mjs";
import { createBridgeClient } from "../../sp-tasks/lib/bridge-client.js";
import { createBridgeClient as createPlugin, BRIDGE_URL } from "../../sp-hana-bridge/src/companion.mjs";
import { registerAttachmentTools } from "../../sp-tasks/lib/attachments-tools.js";

const deferred = () => {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
};
const turn = () => new Promise(setImmediate);
const syntheticFile = "/synthetic/transport-attachment.txt";
const emptyRevision = "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945";

async function fixture(t, { startPlugin = true, holdWrite = false, partialAttachmentRequest = false } = {}) {
  const requestBodyStarted = deferred(), requestRead = deferred(), callerClosed = deferred(), writeCommitted = deferred(), writeRelease = deferred();
  const auth = { protocol: 1, enabled: true, controlToken: "c".repeat(43), pluginToken: "p".repeat(43) };
  const service = await createBridgeServer({ ...auth, port: 0, executeTimeoutMs: 3000, leaseMs: 5000, holdMs: 500, maxPending: 1 });
  const origin = `http://127.0.0.1:${service.port}`;
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), "hana-expanded-transport-"));
  const abort = new AbortController(), tools = {}, deliveries = [], receipts = [], calls = [];
  const state = { tasks: { synthetic: { id: "synthetic", attachments: [] } }, tags: {} };
  let writes = 0, plugin;
  service.server.on("request", (req, res) => {
    if (req.url === "/internal/execute") {
      req.once("data", () => requestBodyStarted.resolve());
      req.once("end", () => requestRead.resolve());
      res.once("close", () => callerClosed.resolve());
    }
  });
  t.after(async () => {
    writeRelease.resolve(); abort.abort(); plugin?.unload();
    await service.close(); await plugin?.finished();
    await fs.rm(dataDir, { recursive: true, force: true });
  });
  async function localFetch(route, init) {
    assert.ok(["/internal/status", "/internal/execute", "/plugin/poll", "/plugin/result"].includes(route));
    return fetch(origin + route, { ...init, redirect: "error", signal: AbortSignal.any([AbortSignal.timeout(5000), ...(init.signal ? [init.signal] : [])]) });
  }
  // Exercise cancellation while readJson is still consuming an incomplete real
  // HTTP request, before validation or queue insertion can happen.
  function partialRequest(init) {
    return new Promise((resolve, reject) => {
      const request = http.request(origin + "/internal/execute", { method: "POST", headers: { ...init.headers, "Content-Length": Buffer.byteLength(init.body) } }, (response) => {
        const chunks = [];
        response.on("data", (chunk) => chunks.push(chunk));
        response.on("end", () => resolve(new Response(Buffer.concat(chunks), { status: response.statusCode })));
      });
      const cancel = () => request.destroy(new Error("Synthetic caller disconnected"));
      abort.signal.addEventListener("abort", cancel, { once: true });
      request.once("close", () => abort.signal.removeEventListener("abort", cancel));
      request.once("error", reject);
      request.write(init.body.slice(0, Math.floor(init.body.length / 2)));
    });
  }
  const runtime = { runtimeId: "synthetic-runtime", state: "ready", profile: "native", service: { id: "sp-bridge", state: "ready", port: service.port } };
  const sdk = {
    dataDir,
    tools: { register: async (definition) => { tools[definition.name] = definition; } },
    storage: { global: { get: async () => structuredClone(auth), set: async () => { throw new Error("Unexpected storage write"); } } },
    runtime: {
      list: async () => [runtime], get: async () => runtime,
      start: async () => { throw new Error("Unexpected runtime start"); }, stop: async () => { throw new Error("Unexpected runtime stop"); },
      fetch: async (_id, route, init) => {
        const op = route === "/internal/execute" ? JSON.parse(init.body).op : null;
        if (op) calls.push(op);
        if (op === "attachments.add" && partialAttachmentRequest) return partialRequest(init);
        return localFetch(route, { ...init, ...(op === "attachments.add" ? { signal: abort.signal } : {}) });
      },
    },
  };
  const client = createBridgeClient(sdk, { port: service.port });
  await client.restore();
  const firstPoll = deferred();
  const api = {
    getAppState: async () => structuredClone(state),
    updateTask: async (id, patch) => {
      assert.equal(id, "synthetic");
      assert.deepEqual(Object.keys(patch), ["attachments"]);
      writes++;
      Object.assign(state.tasks[id], structuredClone(patch));
      writeCommitted.resolve();
      if (holdWrite) await writeRelease.promise;
    },
    getSecret: async () => `HANA-SP1.${Buffer.from(JSON.stringify({ protocol: 1, url: BRIDGE_URL, token: auth.pluginToken })).toString("base64url")}`,
    showSnack: () => {},
  };
  plugin = createPlugin(api, {
    clientId: "synthetic-plugin", random: () => 0,
    setTimeout: (callback, ms) => setTimeout(callback, ms < 30000 ? Math.min(ms, 5) : ms),
    fetch: async (rawUrl, init) => {
      const url = new URL(rawUrl);
      assert.equal(url.origin, BRIDGE_URL, "The plugin URL is remapped only to this fixture's loopback server");
      assert.ok(["/plugin/poll", "/plugin/result"].includes(url.pathname));
      const response = await localFetch(url.pathname, init);
      const body = await response.clone().json();
      if (url.pathname === "/plugin/poll") {
        firstPoll.resolve();
        if (body.data?.command) deliveries.push(body.data.command);
      } else receipts.push({ input: JSON.parse(init.body), status: response.status, body });
      return response;
    },
  });
  if (startPlugin) { await plugin.start(); await firstPoll.promise; }
  else {
    // Establish the same plugin lease without letting it collect pending commands yet.
    const response = await localFetch("/plugin/poll", { method: "POST", headers: { Authorization: `Bearer ${auth.pluginToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ clientId: "synthetic-plugin", protocol: 1, version: "0.8.0" }) });
    assert.equal(response.status, 200);
    await response.json();
  }
  await registerAttachmentTools(sdk, { bridge: client, guard: (fn) => fn, ok: (value) => value });
  const add = () => tools.sp_tasks_attachments.execute({ action: "add", taskId: "synthetic", kind: "file", path: syntheticFile, expectedRevision: emptyRevision }).then(
    (result) => ({ result }), (error) => ({ error: { code: error.code, outcomeUnknown: error.outcomeUnknown } }),
  );
  // A successful later command proves the real plugin loop ran past any attachment work.
  const drain = async () => {
    assert.deepEqual(await client.execute("tags.list", {}), { tags: [] });
    await turn();
  };
  const queued = async () => {
    await requestRead.promise;
    const response = await localFetch("/internal/execute", { method: "POST", headers: { Authorization: `Bearer ${auth.controlToken}`, "Content-Type": "application/json" }, body: JSON.stringify({ op: "tags.list", args: {} }) });
    assert.equal(response.status, 429, "The attachment occupies the single queue slot");
    assert.equal((await response.json()).error.code, "SP_BRIDGE_BUSY");
  };
  return { add, drain, queued, plugin, requestBodyStarted, callerClosed, writeCommitted, writeRelease, state, deliveries, receipts, calls, writes: () => writes, abort };
}

test("T02 disconnect during an incomplete attachment request prevents first delivery", { timeout: 10000 }, async (t) => {
  const f = await fixture(t, { partialAttachmentRequest: true });
  const pending = f.add();
  await f.requestBodyStarted.promise;
  assert.equal(f.deliveries.length, 0, "No command existed when the caller left");
  f.abort.abort();
  await f.callerClosed.promise;
  assert.deepEqual(await pending, { error: { code: "SP_BRIDGE_ERROR", outcomeUnknown: true } });
  await f.drain();
  assert.equal(f.writes(), 0, "An incomplete abandoned request must never become a command");
  assert.deepEqual(f.state.tasks.synthetic.attachments, []);
  assert.equal(f.deliveries.filter((command) => command.op === "attachments.add").length, 0);
  assert.equal(f.calls.filter((op) => op === "attachments.add").length, 1, "Unknown writes must not be automatically retried");
  assert.equal(f.plugin.status().active, true, "The independently paired plugin remains connected");
});

test("T02 caller disconnect cancels a queued uncollected attachment", { timeout: 10000 }, async (t) => {
  const f = await fixture(t, { startPlugin: false });
  const pending = f.add();
  await f.queued();
  f.abort.abort();
  await f.callerClosed.promise;
  assert.deepEqual(await pending, { error: { code: "SP_BRIDGE_ERROR", outcomeUnknown: true } });
  await f.plugin.start();
  await f.drain();
  assert.equal(f.writes(), 0);
  assert.equal(f.deliveries.filter((command) => command.op === "attachments.add").length, 0);
});

test("T02 a connected caller adds file-path metadata once", { timeout: 10000 }, async (t) => {
  const f = await fixture(t);
  const pending = f.add();
  const outcome = await pending;
  assert.equal(outcome.error, undefined);
  assert.equal(outcome.result.attachments.length, 1);
  assert.equal(outcome.result.attachments[0].type, "FILE");
  assert.equal(outcome.result.attachments[0].title, "transport-attachment.txt");
  await f.drain();
  assert.equal(f.writes(), 1);
  assert.equal(f.state.tasks.synthetic.attachments.length, 1);
  assert.equal(f.deliveries.filter((command) => command.op === "attachments.add").length, 1);
  assert.equal(f.calls.filter((op) => op === "attachments.add").length, 1);
});

test("T02 disconnect after delivery preserves the committed write and accepts a late receipt without replay", { timeout: 10000 }, async (t) => {
  const f = await fixture(t, { holdWrite: true });
  const pending = f.add();
  await f.writeCommitted.promise;
  f.abort.abort();
  await f.callerClosed.promise;
  assert.deepEqual(await pending, { error: { code: "SP_BRIDGE_ERROR", outcomeUnknown: true } });
  f.writeRelease.resolve();
  await f.drain();
  assert.equal(f.writes(), 1);
  assert.equal(f.state.tasks.synthetic.attachments.length, 1, "A delivered write cannot be rolled back by the transport");
  const commands = f.deliveries.filter((command) => command.op === "attachments.add");
  assert.equal(commands.length, 1);
  const receipt = f.receipts.find((entry) => entry.input.id === commands[0].id);
  assert.equal(receipt.status, 200);
  assert.equal(receipt.body.data.accepted, true);
  assert.equal(receipt.body.data.late, true);
  assert.equal(f.calls.filter((op) => op === "attachments.add").length, 1);
});
