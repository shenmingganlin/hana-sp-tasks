import assert from "node:assert/strict";
import test from "node:test";
import { buildRuntimeHelp } from "../../sp-tasks/lib/runtime-help.js";

const failure = (overrides = {}) => ({
  version: "0.16.1", recovery: { action: "hana-help" },
  bridge: { enabled: true, configured: true, running: false, connected: false, desiredProfile: "native",
    error: { code: "APP_RUNTIME_SANDBOX_UNAVAILABLE", message: "private-raw-error" } },
  requirements: { platform: "win32", nativeIdentity: "not-checked" }, ...overrides,
});

test("Windows native help asks for diagnosis before conditional update repair", () => {
  const help = buildRuntimeHelp(failure());
  assert.match(help.prompt, /任务台安装与连接/);
  assert.match(help.prompt, /先只读/);
  assert.match(help.prompt, /APP_RUNTIME_SANDBOX_UNAVAILABLE/);
  assert.match(help.prompt, /不能仅凭.*错误码/);
  assert.match(help.prompt, /--native-identity-status/);
  assert.match(help.prompt, /1306/);
  assert.match(help.prompt, /确认.*同意[\s\S]*官方.*初始化/);
  assert.match(help.steps.join("\n"), /更新[\s\S]*确认/);
  assert.doesNotMatch(help.prompt, /private-raw-error/);
});

test("support text only carries bounded non-secret facts", () => {
  const input = failure();
  Object.assign(input.bridge, { controlToken: "private-control", pluginToken: "private-plugin", pairingCode: "HANA-SP1.private", path: "X:/private/home" });
  const help = buildRuntimeHelp(input);
  assert.doesNotMatch(JSON.stringify(help), /private-|HANA-SP1\./);
  assert.match(help.prompt, /0\.16\.1/);
  const malformed = buildRuntimeHelp(failure({ version: "private-version\n".repeat(1000),
    bridge: { desiredProfile: "private-profile", error: { code: "private-code" } }, requirements: { platform: "private-platform" } }));
  assert.doesNotMatch(JSON.stringify(malformed), /private-/);
  assert.ok(malformed.prompt.length < 6000);
});

test("local-machine, other systems and unknown profiles never get Windows identity commands", () => {
  for (const [platform, desiredProfile] of [["win32", "local-machine"], ["linux", "native"], ["darwin", "native"], ["win32", undefined]]) {
    const help = buildRuntimeHelp(failure({ bridge: { desiredProfile, error: { code: "APP_RUNTIME_SANDBOX_UNAVAILABLE" } }, requirements: { platform } }));
    assert.doesNotMatch(JSON.stringify(help), /1306|--native-identity|hana-win-sandbox|管理员初始化/);
    assert.match(help.prompt, /当前.*运行模式/);
  }
});

test("permission denials direct the user to the relevant grant instead of initialization", () => {
  for (const profile of ["native", "local-machine"]) {
    const help = buildRuntimeHelp(failure({ bridge: { desiredProfile: profile,
      error: { code: profile === "native" ? "APP_RUNTIME_NATIVE_DENIED" : "APP_RUNTIME_LOCAL_MACHINE_DENIED" } } }));
    assert.match(help.prompt, new RegExp(`app/runtime\\.${profile}`));
    assert.doesNotMatch(JSON.stringify(help), /1306|--native-identity|管理员初始化/);
  }
});

test("normal waiting, disabled and recovered connections have no host-repair prompt", () => {
  for (const action of ["none", "wait", "pair", "inspect", "download"]) {
    assert.equal(buildRuntimeHelp(failure({ recovery: { action } })), null);
  }
});
