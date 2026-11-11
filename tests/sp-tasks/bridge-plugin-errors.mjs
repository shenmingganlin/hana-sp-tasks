import assert from "node:assert/strict";
import test from "node:test";
import { safePluginError } from "../../sp-tasks/lib/bridge-plugin-errors.js";

test("a write verification failure without an old-plugin flag remains uncertain", () => {
  const safe = safePluginError({ error: { code: "SP_VERIFY_FAILED", message: "private-sentinel" } }, { isWrite: true });
  assert.equal(safe.code, "SP_VERIFY_FAILED");
  assert.equal(safe.outcomeUnknown, true);
  assert.equal(safe.message.includes("private-sentinel"), false);
});
test("a stale confirmation with explicitly uncertain outcome never asserts no write", () => {
  const safe = safePluginError({ error: { code: "SP_CONFIRMATION_STALE", message: "private-sentinel" }, outcomeUnknown: true }, { isWrite: true });
  assert.equal(safe.outcomeUnknown, true);
  assert.doesNotMatch(safe.message, /未执行修改/);
});
