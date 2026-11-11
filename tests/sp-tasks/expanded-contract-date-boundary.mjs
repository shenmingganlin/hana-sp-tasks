import assert from "node:assert/strict";
import test, { afterEach } from "node:test";
import { registerPreferenceTools } from "../../sp-tasks/lib/preference-tools.js";
import { createCommandExecutor } from "../../sp-hana-bridge/src/companion.mjs";
import { applyDayBoundary, refreshDayBoundary } from "../../sp-tasks/lib/day-boundary.js";
import { getDayStartMinutes, localDay } from "../../sp-tasks/lib/date.js";

globalThis.fetch = async () => { throw new Error("Live network forbidden"); };
afterEach(() => applyDayBoundary(0, 0));

// A late preference read must not undo a verified newer write to the same logical-day cache.
for (const lateFailure of [false, true]) {
  test(`T05 a stale ${lateFailure ? "failed" : "successful"} refresh cannot replace the saved day boundary`, async () => {
    applyDayBoundary(0, 0);
    let resolveOld, rejectOld, oldReads = 0;
    const oldBridge = { execute: (op, args) => {
      assert.equal(op, "preferences.list");
      assert.deepEqual(args, { section: "misc" });
      oldReads++;
      return new Promise((resolve, reject) => { resolveOld = resolve; rejectOld = reject; });
    } };
    const a = refreshDayBoundary(oldBridge);
    const b = refreshDayBoundary(oldBridge);
    assert.equal(oldReads, 1);

    const config = { misc: { startOfNextDayTime: "00:00" } };
    let writes = 0, tool;
    const executor = createCommandExecutor({
      getAppState: async () => ({ globalConfig: structuredClone(config) }),
      dispatchAction: async (action) => {
        assert.equal(action.sectionKey, "misc");
        config.misc = structuredClone(action.sectionCfg);
        writes++;
      },
    });
    await registerPreferenceTools({ tools: { register: async (definition) => { tool = definition; } } }, {
      bridge: {
        status: async () => ({ enabled: true, running: true, connected: true, protocol: 1, pluginVersion: "0.8.0" }),
        execute: async (op, args) => {
          const result = await executor(op, args);
          assert.equal(result.ok, true);
          return result.data;
        },
      },
      guard: (work) => work,
      ok: (result) => ({ ok: true, ...result }),
    });
    const updated = await tool.execute({ action: "update", section: "misc", expected: { startOfNextDayTime: "00:00" }, updates: { startOfNextDayTime: "04:00" } });
    assert.equal(updated.verification, "applied-state");
    assert.equal(writes, 1);
    assert.equal(config.misc.startOfNextDayTime, "04:00");
    assert.equal(getDayStartMinutes(), 240);

    if (lateFailure) rejectOld(new Error("Synthetic delayed read failure"));
    else resolveOld({ settings: { startOfNextDayTime: "00:00" } });
    assert.deepEqual(await Promise.all([a, b]), [240, 240]);
    assert.equal(localDay(new Date(2026, 10, 9, 2, 30)), "2026-11-08");

    let newReads = 0;
    const freshBridge = { execute: async () => { newReads++; return { settings: { startOfNextDayTime: "08:00" } }; } };
    assert.equal(await refreshDayBoundary(freshBridge, Date.now() + 1_000), 240);
    assert.equal(newReads, 0, "The verified write starts its own fresh cache interval");
    assert.equal(await refreshDayBoundary(freshBridge, Date.now() + 60_001), 480);
    assert.equal(newReads, 1, "Refresh still works after the newer cache expires");
  });
}
