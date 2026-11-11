import assert from "node:assert/strict";
import test from "node:test";
import {
  UI_AUTOMATION_OPS, UI_AUTOMATION_ERRORS, UI_VERIFICATION_LEVELS,
  READ_OPS, isReadOp, validateUiAutomationCommand, requireUiAutomation,
} from "../../sp-tasks/lib/ui-automation-contract.js";

test("ui automation ops, errors and verification levels are fixed", () => {
  assert.deepEqual([...UI_AUTOMATION_OPS], ["ui.configure", "ui.probe"]);
  assert.equal(UI_AUTOMATION_ERRORS.disabled, "SP_UI_DISABLED");
  assert.equal(UI_AUTOMATION_ERRORS.unsupported, "SP_UI_UNSUPPORTED");
  assert.equal(UI_AUTOMATION_ERRORS.stateMismatch, "SP_UI_STATE_MISMATCH");
  assert.equal(UI_AUTOMATION_ERRORS.notFound, "SP_UI_NOT_FOUND");
  assert.equal(UI_AUTOMATION_ERRORS.timeout, "SP_UI_TIMEOUT");
  assert.equal(UI_AUTOMATION_ERRORS.confirmRequired, "SP_UI_CONFIRM_REQUIRED");
  assert.equal(UI_AUTOMATION_ERRORS.partial, "SP_UI_PARTIAL");
  assert.deepEqual([...UI_VERIFICATION_LEVELS], ["verified", "submitted", "unverified", "partial", "outcomeUnknown"]);
  assert.deepEqual([...READ_OPS], ["ui.probe"]);
  assert.equal(isReadOp("ui.probe"), true);
  assert.equal(isReadOp("projects.list"), true);
  assert.equal(isReadOp("ui.configure"), false);
});

test("ui automation command validation is closed", () => {
  assert.deepEqual(validateUiAutomationCommand("ui.configure", { enabled: true }), { enabled: true });
  assert.deepEqual(validateUiAutomationCommand("ui.configure", { enabled: false }), { enabled: false });
  assert.deepEqual(validateUiAutomationCommand("ui.probe", {}), {});
  for (const args of [null, [], "x", { enabled: "true" }, { enabled: true, extra: 1 }, {}]) {
    assert.throws(() => validateUiAutomationCommand("ui.configure", args), (error) => error.code === "SP_BAD_INPUT");
  }
  assert.throws(() => validateUiAutomationCommand("ui.probe", { x: 1 }), (error) => error.code === "SP_BAD_INPUT");
  assert.throws(() => validateUiAutomationCommand("ui.focus.start", {}), (error) => error.code === "SP_BAD_INPUT");
});

test("requireUiAutomation rejects writes while disabled and allows probes", () => {
  assert.throws(() => requireUiAutomation({ enabled: false }), (error) => error.code === "SP_UI_DISABLED");
  assert.doesNotThrow(() => requireUiAutomation({ enabled: true }));
});
