import assert from "node:assert/strict";
import test from "node:test";
import { createTaskManager } from "../../sp-tasks/lib/archive-management.js";
import { createArchiveJournal } from "../../sp-tasks/lib/archive-snapshot.js";

globalThis.fetch = async () => { throw new Error("Live network forbidden"); };
const cfg = { baseUrl: "http://synthetic.invalid", accessToken: "synthetic-only" };
const originalDoneOn = 1_600_000_000_000;
const clone = (value) => structuredClone(value);
const response = (data) => new Response(JSON.stringify({ ok: true, data }), { status: 200 });
const notFound = () => new Response(JSON.stringify({ ok: false, error: { code: "TASK_NOT_FOUND", message: "Synthetic task absent" } }), { status: 404 });

function fixture(schedule, { currentSchedule, ignorePatch = false, isDone = true } = {}) {
  const state = {
    active: { id: "synthetic-root", title: "Synthetic root", parentId: null, subTaskIds: [], projectId: "INBOX_PROJECT", tagIds: [], isDone, ...(isDone ? { doneOn: originalDoneOn } : {}), ...clone(schedule) },
    archived: null,
    store: new Map(),
    writes: [],
  };
  let bridgeCalls = 0;
  const sdk = {
    storage: { global: {
      get: async (key) => clone(state.store.get(key) ?? null),
      set: async (key, value) => { state.store.set(key, clone(value)); },
      delete: async (key) => { state.store.delete(key); },
      keys: async () => [...state.store.keys()],
    } },
    network: { fetch: async (raw, init) => {
      const url = new URL(raw);
      assert.equal(url.origin, cfg.baseUrl);
      assert.equal(init.headers.Authorization, `Bearer ${cfg.accessToken}`);
      const path = url.pathname, method = init.method;
      const body = init.body === undefined ? undefined : JSON.parse(init.body);
      if (method === "GET" && path === "/tasks") {
        const rows = url.searchParams.get("source") === "archived" ? [state.archived] : [state.active, state.archived];
        return response(rows.filter(Boolean));
      }
      assert.ok(path === "/tasks/synthetic-root" || path === "/tasks/synthetic-root/archive" || path === "/tasks/synthetic-root/restore", `Unexpected route ${path}`);
      if (method === "GET") return state.active ? response(state.active) : notFound();
      state.writes.push({ method, path, body });
      if (method === "POST" && path.endsWith("/archive")) {
        state.archived = state.active;
        state.active = null;
        state.archived.isDone = true;
        delete state.archived.dueDay;
        delete state.archived.dueWithTime;
        return response({ id: "synthetic-root", archived: true });
      }
      if (method === "POST" && path.endsWith("/restore")) {
        state.active = state.archived;
        state.archived = null;
        state.active.isDone = false;
        delete state.active.doneOn;
        Object.assign(state.active, currentSchedule);
        return response(state.active);
      }
      if (method === "PATCH" && path === "/tasks/synthetic-root") {
        assert.ok(Object.keys(body).every((key) => ["dueDay", "dueWithTime"].includes(key)), "Completion-loss mode may restore scheduling, never completion");
        if (!ignorePatch) Object.assign(state.active, body);
        return response(state.active);
      }
      assert.fail(`Unexpected operation ${method} ${path}`);
    } },
  };
  const manager = createTaskManager(sdk, { bridge: {
    status: async () => { bridgeCalls++; throw new Error("No synthetic companion connected"); },
    execute: async () => { bridgeCalls++; throw new Error("Completion must not be repaired in native mode"); },
  } });
  return {
    state,
    run: (args) => manager({ taskIds: ["synthetic-root"], ...args }, cfg),
    journal: createArchiveJournal(sdk, cfg),
    scheduleWrites: () => state.writes.filter((request) => request.method === "PATCH"),
    bridgeCalls: () => bridgeCalls,
  };
}

for (const [name, schedule] of [["dueDay", { dueDay: "2026-11-15" }], ["dueWithTime", { dueWithTime: 1_790_000_000_000 }]]) {
  // Allowing native completion changes must not authorize silently losing the separately saved schedule.
  test(`T07 native completion-loss restore preserves the completed root's ${name}`, async () => {
    const f = fixture(schedule);
    assert.equal((await f.run({ action: "archive" })).failed, 0);
    const archived = await f.journal.find("synthetic-root");
    assert.equal(archived.items[0].schedule[name], schedule[name]);
    assert.equal(f.state.archived[name], undefined);
    const result = await f.run({ action: "restore", allowCompletionLoss: true });
    assert.equal(result.failed, 0, JSON.stringify(result));
    assert.equal(f.state.active[name], schedule[name]);
    assert.equal(result.completionSync.rescheduled, 1);
    assert.deepEqual(f.scheduleWrites().map((request) => request.body), [schedule]);
    assert.equal(f.state.active.isDone, false);
    assert.equal(f.state.active.doneOn, undefined);
    assert.equal(result.results[0].completionPreserved, false);
    assert.deepEqual(result.results[0].pendingCompletionIds, ["synthetic-root"]);
    assert.equal((await f.journal.find("synthetic-root")).items[0].phase, "pending");
    assert.equal(f.bridgeCalls(), 0);
  });
}

test("T07 native completion-loss restore keeps a schedule already set after native restore", async () => {
  const f = fixture({ dueDay: "2026-11-15" }, { currentSchedule: { dueDay: "2026-12-01" } });
  assert.equal((await f.run({ action: "archive" })).failed, 0);
  assert.equal((await f.run({ action: "restore", allowCompletionLoss: true })).failed, 0);
  assert.equal(f.state.active.dueDay, "2026-12-01");
  assert.deepEqual(f.scheduleWrites(), []);
  assert.equal(f.bridgeCalls(), 0);
});

test("T07 native completion-loss restore reports an unverified schedule and keeps recovery", async () => {
  const f = fixture({ dueDay: "2026-11-15" }, { ignorePatch: true });
  assert.equal((await f.run({ action: "archive" })).failed, 0);
  const result = await f.run({ action: "restore", allowCompletionLoss: true });
  assert.equal(result.completionSync.rescheduled, 0);
  assert.equal(result.completionSync.failed[0]?.code, "SP_SCHEDULE_VERIFY_FAILED");
  assert.equal(result.completionSync.failed[0]?.outcomeUnknown, true);
  assert.equal((await f.journal.find("synthetic-root")).items[0].phase, "pending");
  assert.equal(f.state.active.dueDay, undefined);
  assert.equal(f.state.active.isDone, false);
  assert.equal(f.scheduleWrites().length, 1);
  assert.equal(f.bridgeCalls(), 0);
});

test("T07 native restore still restores scheduling when completion already matches", async () => {
  const f = fixture({ dueDay: "2026-11-15" }, { isDone: false });
  assert.equal((await f.run({ action: "archive" })).failed, 0);
  const result = await f.run({ action: "restore", allowCompletionLoss: true });
  assert.equal(result.failed, 0, JSON.stringify(result));
  assert.equal(f.state.active.dueDay, "2026-11-15");
  assert.equal(result.completionSync.rescheduled, 1);
  assert.equal((await f.journal.find("synthetic-root")).items[0].phase, "complete");
  assert.equal(f.bridgeCalls(), 0);
});
