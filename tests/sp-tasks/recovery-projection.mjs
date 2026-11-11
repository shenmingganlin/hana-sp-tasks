import assert from "node:assert/strict";
import test from "node:test";
import { projectRecovery } from "../../sp-tasks/lib/recovery-projection.js";

const base = { pairing: { state: "waiting" }, requirements: {}, compatibility: {} };
test("a lifecycle transition projects as waiting, not as a permission problem", () => {
  for (const bridge of [{ enabled: true, transitioning: true, running: false }, { enabled: true, runtimeState: null, running: false, stopping: false }]) {
    const result = projectRecovery({ ...base, bridge });
    assert.equal(result.action, "wait");
    assert.doesNotMatch(result.detail, /授权|权限|身份/);
  }
});
test("a transition wins over a stale host error message", () => {
  const result = projectRecovery({ ...base, bridge: { enabled: true, transitioning: true, running: false,
    error: { code: "APP_RUNTIME_SANDBOX_UNAVAILABLE" } } });
  assert.equal(result.kind, "starting");
  assert.doesNotMatch(result.detail, /运行环境|身份/);
});
test("unknown owner offers inspection rather than stopping arbitrary processes", () => {
  const result = projectRecovery({ ...base, bridge: { enabled: true, error: { code: "SP_BRIDGE_RUNTIME_CONFLICT" } } });
  assert.equal(result.action, "inspect");
});
test("starting and unfinished stop do not start replacements", () => {
  assert.equal(projectRecovery({ ...base, bridge: { enabled: true, runtimeState: "starting" } }).action, "wait");
  assert.equal(projectRecovery({ ...base, bridge: { enabled: true, error: { code: "SP_BRIDGE_STOP_UNCONFIRMED" } } }).action, "wait");
});
test("a generic sandbox error never guesses Win32 1306", () => {
  const result = projectRecovery({ ...base, bridge: { enabled: true, error: { code: "APP_RUNTIME_SANDBOX_UNAVAILABLE" } } });
  assert.equal(result.action, "hana-help");
  assert.doesNotMatch(JSON.stringify(result), /1306|自动.*管理员/);
});
test("disabled credentials are retained without claiming a missing pairing", () => {
  const result = projectRecovery({ ...base, bridge: { available: true, configured: true, enabled: false }, pairing: { state: "disabled" } });
  assert.equal(result.kind, "disabled");
  assert.match(result.title, /停用/);
  assert.doesNotMatch(result.detail, /输入配对码|尚未配对/);
});
test("local-machine permission denial names only its relevant grant", () => {
  const result = projectRecovery({ ...base, bridge: { desiredProfile: "local-machine", error: { code: "APP_RUNTIME_LOCAL_MACHINE_DENIED" } } });
  assert.match(result.detail, /app\/runtime\.local-machine/);
  assert.doesNotMatch(result.detail, /初始化|native 身份/);
});
test("stale and incompatible plugins lead to different safe actions", () => {
  assert.equal(projectRecovery({ ...base, bridge: { enabled: true }, pairing: { state: "stale" } }).action, "inspect");
  assert.equal(projectRecovery({ ...base, bridge: { enabled: true }, compatibility: { state: "outdated" } }).action, "download");
});
