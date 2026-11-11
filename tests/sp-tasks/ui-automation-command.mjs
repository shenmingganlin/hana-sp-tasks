import assert from "node:assert/strict";
import test from "node:test";
import { executeUiAutomation } from "../../sp-hana-bridge/src/ui-automation/command.mjs";
import { createCommandExecutor } from "../../sp-hana-bridge/src/companion.mjs";

function api() {
  return {
    cfg: { appVersion: "19.3.1" },
    getAppState: async () => ({ globalConfig: { localization: { lng: "zh-CN" } } }),
  };
}

const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };
const fakeDocument = { querySelector: (selector) => selector === "app-root" ? { textContent: "x" } : null };

test("executeUiAutomation requires the switch before probing and rejects unknown ops", async () => {
  const state = { enabled: false };
  // 关闭时连只读探测都不做：开关是总闸，不是只挡写操作。
  await assert.rejects(executeUiAutomation(api(), "ui.probe", {}, state, { fail }), (error) => error.code === "SP_UI_DISABLED");
  assert.equal(state.enabled, false);
  assert.deepEqual(await executeUiAutomation(api(), "ui.configure", { enabled: true }, state, { fail }), { enabled: true });
  assert.equal(state.enabled, true);
  const probe = await executeUiAutomation(api(), "ui.probe", {}, state, { fail });
  assert.equal(probe.appVersion, "19.3.1");
  assert.equal(probe.language, "zh-CN");
  assert.equal(probe.supported, true);
  assert.deepEqual(await executeUiAutomation(api(), "ui.configure", { enabled: false }, state, { fail }), { enabled: false });
  assert.equal(state.enabled, false);
  await assert.rejects(executeUiAutomation(api(), "ui.focus.start", {}, state, { fail }), (error) => error.code === "SP_BAD_INPUT");
});

test("the companion executor dispatches ui.configure and ui.probe and keeps probe read-only", async () => {
  const previous = globalThis.document;
  globalThis.document = fakeDocument;
  try {
    const execute = createCommandExecutor(api());
    // 未 configure 之前探测被拒绝；开关打开后才是只读的。
    const before = await execute("ui.probe", {});
    assert.equal(before.ok, false);
    assert.equal(before.error.code, "SP_UI_DISABLED");
    assert.deepEqual(await execute("ui.configure", { enabled: true }), { ok: true, data: { enabled: true } });
    const probe = await execute("ui.probe", {});
    assert.equal(probe.ok, true);
    assert.equal(probe.data.appVersion, "19.3.1");
    assert.equal(probe.data.supported, true);
    assert.deepEqual(probe.data.missingGroups, []);
    assert.deepEqual(await execute("ui.configure", { enabled: false }), { ok: true, data: { enabled: false } });
    const disabledAgain = await execute("ui.probe", {});
    assert.equal(disabledAgain.ok, false);
    assert.equal(disabledAgain.error.code, "SP_UI_DISABLED");
    const unknown = await execute("ui.focus.start", {});
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error.code, "SP_BAD_INPUT");
  } finally {
    if (previous === undefined) delete globalThis.document; else globalThis.document = previous;
  }
});
