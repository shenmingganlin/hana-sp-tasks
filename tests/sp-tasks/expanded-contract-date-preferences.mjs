import assert from "node:assert/strict";
import test, { after } from "node:test";
import { registerPreferenceTools } from "../../sp-tasks/lib/preference-tools.js";
import { createCommandExecutor, BridgeError } from "../../sp-hana-bridge/src/companion.mjs";
import { setDayStartMinutes } from "../../sp-tasks/lib/date.js";

// The real executor mutates only this synthetic SP state; no server or credentials.
globalThis.fetch = async () => { throw new Error("Live network forbidden"); };
after(() => setDayStartMinutes(0));
async function fixture(mode) {
  const state = { stored: "00:00", writes: 0, reads: 0 };
  const executor = createCommandExecutor({
    getAppState: async () => {
      state.reads++;
      if (mode === "unsupported-before" || mode === "missing-after" && state.writes) return { globalConfig: {} };
      return { globalConfig: { misc: { startOfNextDayTime: mode === "invalid-after" && state.writes ? 240 : state.stored } } };
    },
    dispatchAction: async (action) => {
      assert.equal(action.type, "[Global Config] Update Global Config Section");
      assert.equal(action.sectionKey, "misc");
      assert.deepEqual(action.sectionCfg, { startOfNextDayTime: "04:00" });
      assert.deepEqual(action.meta, { isPersistent: true, entityType: "GLOBAL_CONFIG", entityId: "misc", opType: "UPD" });
      state.stored = action.sectionCfg.startOfNextDayTime;
      state.writes++;
      if (mode === "conflict-after") throw new BridgeError("SP_PREFERENCES_CONFLICT", "Synthetic dispatch acknowledged too late");
    },
  });
  let tool;
  await registerPreferenceTools({ tools: { register: async (definition) => { tool = definition; } } }, {
    bridge: {
      status: async () => ({ enabled: true, running: true, connected: true, protocol: 1, pluginVersion: "0.8.0" }),
      execute: async (op, args) => {
        const result = await executor(op, args);
        if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code, outcomeUnknown: result.outcomeUnknown === true });
        return result.data;
      },
    },
    guard: (work) => work,
    ok: (value) => ({ ok: true, ...value }),
  });
  return { state, update: (expected = "00:00") => tool.execute({ action: "update", section: "misc", expected: { startOfNextDayTime: expected }, updates: { startOfNextDayTime: "04:00" } }) };
}

for (const [mode, code] of [["missing-after", "SP_PREFERENCES_UNSUPPORTED"], ["invalid-after", "SP_PREFERENCES_UNSUPPORTED"], ["conflict-after", "SP_PREFERENCES_CONFLICT"]]) {
  // Losing the executor's uncertainty flag would incorrectly classify an actual write as rejected.
  test(`T03 ${mode} retains outcomeUnknown after the preference write`, async () => {
    const f = await fixture(mode);
    await assert.rejects(f.update(), (error) => {
      assert.equal(error.code, code);
      assert.equal(error.outcomeUnknown, true);
      return true;
    });
    assert.equal(f.state.stored, "04:00");
    assert.equal(f.state.writes, 1, "An uncertain write must not be retried");
  });
}

for (const [mode, expected, code] of [["unsupported-before", "00:00", "SP_PREFERENCES_UNSUPPORTED"], ["normal", "01:00", "SP_PREFERENCES_CONFLICT"]]) {
  test(`T03 ${code} before dispatch remains a known rejection`, async () => {
    const f = await fixture(mode);
    await assert.rejects(f.update(expected), (error) => error.code === code && error.outcomeUnknown !== true);
    assert.equal(f.state.stored, "00:00");
    assert.equal(f.state.writes, 0);
  });
}

test("T03 verified preference update remains successful", async () => {
  const f = await fixture("normal");
  const result = await f.update();
  assert.equal(result.ok, true);
  assert.equal(result.verification, "applied-state");
  assert.equal(f.state.stored, "04:00");
  assert.equal(f.state.writes, 1);
});
