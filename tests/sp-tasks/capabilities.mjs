// Pure catalog/tool tests: no app startup, production settings, or SP requests.
import assert from "node:assert/strict";
import test from "node:test";
import { bridgeCompatibility, capabilityCatalog, registerCapabilityTool, versionAtLeast, RECOMMENDED_PLUGIN_VERSION } from "../../sp-tasks/lib/capabilities.js";
import { PREFERENCE_CAPABILITIES } from "../../sp-tasks/lib/preference-tools.js";
import { UI_CONTROL_CAPABILITIES } from "../../sp-tasks/lib/ui-control-tools.js";
import { ATTACHMENT_CAPABILITIES } from "../../sp-tasks/lib/attachments-tools.js";
import { KEYBOARD_CAPABILITIES } from "../../sp-tasks/lib/keyboard-tools.js";

globalThis.fetch = async () => { throw new Error("Real network is forbidden in capability tests"); };
const ready = (pluginVersion = "0.7.0", extra = {}) => ({ available: true, configured: true, enabled: true, running: true, connected: true, accepting: true, stopping: false, runtimeState: "ready", protocol: 1, pluginVersion, lastSeen: Date.now(), ...extra });
const additions = [{ id: "fixture_extension", label: "Fixture extension", requires: "bridge", minimumPluginVersion: "0.3.0", tools: ["fixture_tool"], description: "A newer capability." }];
const byId = (catalog) => Object.fromEntries(catalog.map((item) => [item.id, item]));

test("stable version comparisons use numeric components and accept valid build metadata", () => {
  assert.equal(RECOMMENDED_PLUGIN_VERSION, "0.7.0");
  for (const [actual, required, expected] of [
    ["0.1.0", "0.1.0", true], ["0.1.9", "0.2.0", false], ["0.2.0", "0.1.0", true],
    ["0.2.9", "0.3.0", false], ["0.3.0", "0.3.0", true], ["0.3.1", "0.3.0", true],
    ["0.10.0", "0.3.0", true], ["0.3.0", "0.10.0", false], ["1.0.0", "0.99.99", true],
    ["0.3.0+build.12-ab", "0.3.0", true], ["0.3.0", "0.3.0+build.1", true],
  ]) assert.equal(versionAtLeast(actual, required), expected, `${actual} >= ${required}`);
});

test("prerelease, unknown, malformed and unsafe versions cannot pass a capability gate", () => {
  const invalid = [undefined, null, 3, {}, "", "unknown", "memory", "0.3", "v0.3.0", " 0.3.0", "0.3.0 ", "0.3.0\n", "00.3.0", "0.03.0", "0.3.00", "0.3.0-beta.1", "1.0.0-rc.1", "0.3.0+", "0.3.0+.", "0.3.0+build..1", "0.3.0+build.", "0.3.0+build_1", "9007199254740992.0.0", "0.9007199254740992.0"];
  for (const version of invalid) {
    assert.equal(versionAtLeast(version, "0.3.0"), false, `actual ${String(version)}`);
    assert.equal(versionAtLeast("1.0.0", version), false, `minimum ${String(version)}`);
  }
});

test("compatibility and individual capabilities distinguish old and current plugins without disabling older features", () => {
  for (const [version, compatibility, projectReady, completionReady, extensionReady, updateAvailable] of [
    ["0.1.0", "outdated", true, false, false, false], ["0.2.0", "outdated", true, true, false, false],
    ["0.3.0", "outdated", true, true, true, false], ["0.3.0+local.1", "outdated", true, true, true, false],
    ["0.4.0", "outdated", true, true, true, false], ["0.4.0+local.1", "outdated", true, true, true, false],
    ["0.5.0", "outdated", true, true, true, false], ["0.5.0+local.1", "outdated", true, true, true, false],
    ["0.6.0", "outdated", true, true, true, false],
    // 0.8.0 加了文件附件：0.7.0 仍然兼容（旧功能齐全），只是有可选的更新。
    ["0.7.0", "compatible", true, true, true, true], ["0.7.0+local.1", "compatible", true, true, true, true],
    ["0.8.0", "compatible", true, true, true, true],
    ["0.8.1", "compatible", true, true, true, false],
    ["1.0.0", "compatible", true, true, true, false], ["0.3.0-rc.1", "unknown", false, false, false, false],
    ["unknown", "unknown", false, false, false, false], [null, "unknown", false, false, false, false],
  ]) {
    const bridge = ready(version), catalog = byId(capabilityCatalog(bridge, additions));
    assert.equal(bridgeCompatibility(bridge).state, compatibility, String(version));
    assert.equal(bridgeCompatibility(bridge).requiredVersion, "0.7.0");
    assert.equal(bridgeCompatibility(bridge).latestVersion, "0.8.1");
    assert.equal(bridgeCompatibility(bridge).updateAvailable, updateAvailable, String(version));
    assert.equal(catalog.projects.available, projectReady, String(version));
    assert.equal(catalog.tags.available, projectReady, String(version));
    assert.equal(catalog.completion.available, completionReady, String(version));
    assert.equal(catalog.fixture_extension.available, extensionReady, String(version));
    assert.equal(catalog.fixture_extension.status, extensionReady ? "ready" : "needs_upgrade");
  }
});

test("unimplemented work is distinguished from public API gaps and upstream persistence defects", () => {
  const catalog = byId(capabilityCatalog(ready()));
  for (const id of ["image_attachments"]) {
    assert.equal(catalog[id].requires, "not_implemented");
    assert.equal(catalog[id].status, "not_implemented");
    assert.equal(catalog[id].available, false);
    assert.equal(catalog[id].blocker, undefined);
  }
  assert.equal(byId(capabilityCatalog(ready("0.7.0"))).additional_order.status, "ready");
  assert.equal(byId(capabilityCatalog(ready("0.7.0"))).additional_order.minimumPluginVersion, "0.7.0");
  for (const id of ["tag_delete", "advanced_repeat", "focus_session", "countdown_start", "boards", "ui_state"]) {
    assert.equal(catalog[id].status, "unsupported");
    assert.equal(catalog[id].blocker, "public_api");
    assert.equal(catalog[id].available, false);
  }
  assert.equal(byId(capabilityCatalog(ready("0.7.0"))).project_archive.status, "ready");
  assert.equal(byId(capabilityCatalog(ready("0.7.0"))).project_archive.minimumPluginVersion, "0.7.0");
  assert.equal(byId(capabilityCatalog(ready("0.7.0"))).global_settings.status, "ready");
  assert.equal(byId(capabilityCatalog(ready("0.7.0"))).global_settings.minimumPluginVersion, "0.7.0");
  assert.equal(byId(capabilityCatalog(ready("0.6.0"))).global_settings.status, "needs_upgrade");
  assert.equal(catalog.counter_create.blocker, "upstream_bug");
});

test("all seven new capability groups require 0.5.0 while older preference groups retain their gates", () => {
  const extensions = [...PREFERENCE_CAPABILITIES, ...UI_CONTROL_CAPABILITIES, ...ATTACHMENT_CAPABILITIES, ...KEYBOARD_CAPABILITIES];
  const old = byId(capabilityCatalog(ready("0.4.0"), extensions));
  const current = byId(capabilityCatalog(ready(), extensions));
  const newIds = ["display_preferences", "task_behavior_preferences", "tracking_preferences", "reminder_preferences", "ui_control", "task_attachments", "keyboard_preferences"];
  for (const id of newIds) {
    assert.equal(old[id].status, "needs_upgrade", id);
    assert.equal(current[id].status, "ready", id);
    assert.equal(current[id].minimumPluginVersion, "0.5.0", id);
  }
  for (const id of ["preferences", "focus_preferences", "break_preferences"]) assert.equal(old[id].status, "ready", id);
  assert.equal(new Set(Object.values(current).map((item) => item.id)).size, capabilityCatalog(ready(), extensions).length);
  assert.equal(current.image_attachments.status, "not_implemented");
  assert.equal(current.ui_state.status, "unsupported");
});

test("file attachments are gated on 0.8.0 without holding link attachments back", () => {
  const at = (version) => byId(capabilityCatalog(ready(version), [...ATTACHMENT_CAPABILITIES]));
  for (const [version, status] of [["0.7.0", "needs_upgrade"], ["0.8.0", "ready"], ["1.0.0", "ready"]]) {
    assert.equal(at(version).file_attachments.status, status, version);
    assert.equal(at(version).task_attachments.status, "ready", version);
  }
  const file = at("0.8.0").file_attachments;
  assert.equal(file.requires, "bridge"); assert.equal(file.minimumPluginVersion, "0.8.0");
  assert.deepEqual(file.tools, ["sp_tasks_attachments"]);
  // 图片附件没有进入这一阶段，不能因为文件附件开了就跟着变成可用。
  assert.equal(at("1.0.0").image_attachments.status, "not_implemented");
  // 连接不可用时，文件附件和链接附件一样只能报「未配对」，不能说成版本不够。
  assert.equal(capabilityCatalog(ready("0.8.0", { connected: false })).find((item) => item.id === "file_attachments").status, "needs_pairing");
});

test("a current plugin never makes an unavailable or unhealthy bridge usable", () => {
  for (const bridge of [undefined, null, {}, ready("0.3.0", { available: false }), ready("0.3.0", { enabled: false }), ready("0.3.0", { running: false, runtimeState: "starting" }), ready("0.3.0", { connected: false }), ready("0.3.0", { accepting: false }), ready("0.3.0", { stopping: true }), ready("0.3.0", { error: { code: "SP_BRIDGE_ERROR", message: "Synthetic failure" } }), ready("0.3.0", { protocol: 2 }), ready("0.3.0", { protocol: "1" }), ready("0.3.0", { protocol: undefined })]) {
    const catalog = capabilityCatalog(bridge, additions);
    assert.ok(catalog.filter((item) => item.requires === "bridge").every((item) => !item.available && item.status === "needs_pairing"));
    assert.notEqual(bridgeCompatibility(bridge).state, "compatible");
  }
});

test("REST availability describes implemented features without claiming a tested connection", () => {
  for (const bridge of [undefined, ready("0.1.0"), ready("0.3.0", { error: { code: "SP_BRIDGE_ERROR" } })]) {
    const catalog = capabilityCatalog(bridge), rest = catalog.filter((item) => item.requires === "rest");
    assert.deepEqual(rest.map((item) => item.id), ["tasks", "time", "archive", "repeat", "notes", "planned_schedule", "counter_values"]);
    for (const item of rest) {
      assert.equal(item.available, true); assert.equal(item.status, "rest");
      assert.match(item.reason, /实际连接/);
    }
    for (const item of catalog.filter((item) => item.requires === "unsupported")) {
      assert.equal(item.available, false); assert.equal(item.status, "unsupported"); assert.ok(item.reason);
    }
  }
});

async function toolFixture() {
  const tools = new Map(), calls = [];
  const sdk = {
    tools: { register: async (definition) => { tools.set(definition.name, definition); } },
    network: { fetch: async () => { assert.fail("Capability discovery must not contact SP"); } },
    runtime: { start: async () => { assert.fail("Capability discovery must not start a runtime"); } },
    config: { getAll: async () => { assert.fail("Tool registration must not inspect credentials"); } },
  };
  const guard = (work) => async (args) => {
    try { return await work(args); }
    catch (error) { return { ok: false, code: error.code, message: error.message }; }
  };
  await registerCapabilityTool(sdk, {
    setup: async function () { assert.equal(arguments.length, 0); calls.push("read-setup"); return { app: { version: "fixture" }, capabilities: capabilityCatalog(undefined) }; },
    guard, ok: (data) => ({ ok: true, ...data }),
  });
  return { tools, calls, call: (args) => tools.get("sp_tasks_capabilities").execute(args) };
}

test("the read-only capability tool has a closed schema and strips Hana context without mutation or disclosure", async () => {
  const f = await toolFixture();
  assert.deepEqual([...f.tools.keys()], ["sp_tasks_capabilities"]);
  assert.deepEqual(f.tools.get("sp_tasks_capabilities").parameters, { type: "object", additionalProperties: false, properties: {} });
  assert.equal(f.calls.length, 0);
  const marker = "PRIVATE_CONTEXT_TOKEN_SENTINEL";
  const contexts = [null, Object.freeze({ sessionPath: marker, callToken: marker }), Object.freeze({ document: { access: { token: marker } }, messageText: marker })];
  for (const context of contexts) {
    const input = Object.freeze({ context });
    const result = await f.call(input);
    assert.equal(result.ok, true); assert.equal(input.context, context);
    assert.equal(JSON.stringify(result).includes(marker), false);
  }
  assert.equal(f.calls.length, contexts.length);
});

test("unknown business arguments are rejected before setup even alongside host context", async () => {
  const f = await toolFixture();
  for (const args of [undefined, null, [], "all", 1, { action: "list" }, { context: { callToken: "SECRET" }, token: "SECRET" }, { bogus: undefined }]) {
    const result = await f.call(args);
    assert.equal(result.ok, false); assert.equal(result.code, "SP_BAD_INPUT");
    assert.doesNotMatch(JSON.stringify(result), /SECRET/);
  }
  assert.equal(f.calls.length, 0);
  assert.equal((await f.call({})).ok, true);
  assert.equal(f.calls.length, 1);
});

test("ui automation capability distinguishes pairing, upgrade, setting and probe states", () => {
  const catalog = (version, options = {}) => byId(capabilityCatalog(ready(version), [], options));
  assert.equal(catalog("0.7.0").ui_automation.status, "needs_setting");
  assert.equal(catalog("0.7.0", { uiAutomationEnabled: true, uiSupported: true }).ui_automation.status, "ready");
  assert.equal(catalog("0.7.0", { uiAutomationEnabled: true, uiSupported: true, uiMissingGroups: ["core"] }).ui_automation.status, "needs_sp_update");
  assert.equal(catalog("0.6.0", { uiAutomationEnabled: true }).ui_automation.status, "needs_upgrade");
  assert.equal(byId(capabilityCatalog(ready("0.7.0", { connected: false }), [], { uiAutomationEnabled: true })).ui_automation.status, "needs_pairing");
});

test("a probe that does not support this SP version is never reported as ready", () => {
  // 选择器表按 19.3.1 登记。SP 升到 19.4 时选择器可能全部命中，但页面结构没人验证过；
  // 只看 missingGroups 会把它显示成「可用」，用户以为可以放心用。
  const catalog = (options) => byId(capabilityCatalog(ready("0.7.0"), [], { uiAutomationEnabled: true, ...options })).ui_automation;
  assert.equal(catalog({ uiSupported: false }).status, "needs_sp_update");
  assert.equal(catalog({ uiSupported: false }).available, false);
  assert.equal(catalog({ uiSupported: true }).status, "ready");
  // 没拿到页面探针就只能报未知，不能把未验证的版本显示为可用。
  assert.equal(catalog({}).status, "unknown");
});

test("SP20 probe transport failure stays unknown rather than ready or upgrade-required", () => {
  const item = capabilityCatalog(ready("0.8.0"), [], { sp20Features: undefined })
    .find((row) => row.id === "sp20_features");
  assert.equal(item.available, false);
  assert.equal(item.status, "unknown");
});

test("SP 20 feature switches are their own capability, not folded into general preferences", () => {
  // 七个界面开关从 0.7.0 起就能读写，但它们只在 SP 20 才有意义。
  // 混在「其余偏好」里，模型看不出哪些是新版才有的。
  const catalog = (version) => byId(capabilityCatalog(ready(version), [], { sp20Features: true }));
  for (const version of ["0.7.0", "0.8.0"]) {
    const item = catalog(version).sp20_features;
    assert.ok(item, `missing sp20_features at ${version}`);
    assert.equal(item.requires, "bridge");
    assert.equal(item.minimumPluginVersion, "0.7.0");
    assert.deepEqual(item.tools, ["sp_tasks_preferences"]);
    assert.equal(item.available, true);
  }
  // 0.6.0 没有 appFeatures 分区，必须报「要升级扩展」而不是可用。
  assert.equal(catalog("0.6.0").sp20_features.status, "needs_upgrade");
  assert.equal(catalog("0.6.0").sp20_features.available, false);
  // 桥接没连上时是「未配对」，不能说成版本问题。
  assert.equal(byId(capabilityCatalog(ready("0.8.0", { connected: false }))).sp20_features.status, "needs_pairing");
});

test("the SP 20 feature catalog says what each switch does and that boards data stays out of reach", () => {
  const item = byId(capabilityCatalog(ready("0.8.0"))).sp20_features;
  // 描述要让模型知道「能切开关」不等于「能读写看板数据」。
  assert.match(item.description, /看板/);
  assert.match(item.description, /开关/);
  // 能力目录里看板数据本身仍必须是不可用，不能被新条目带成可用。
  assert.equal(byId(capabilityCatalog(ready("0.8.0"))).boards.status, "unsupported");
});

test("SP 20 features report a missing SP version as an SP problem, not an extension problem", () => {
  // 扩展够新、但 SP 是 19：读不到 appFeatures。这时让用户去更新扩展是错的，
  // 他已经是最新扩展了，该做的是更新 SP。
  const at = (options) => byId(capabilityCatalog(ready("0.8.0"), [], options)).sp20_features;
  const missing = at({ sp20Features: false });
  assert.equal(missing.available, false);
  assert.equal(missing.status, "needs_sp_update");
  assert.match(missing.reason, /SP 20/);
  // 探测通过时照常可用。
  assert.equal(at({ sp20Features: true }).status, "ready");
  // 没探测过（undefined）时不能说可用，也不能误报缺少 SP 版本。
  assert.equal(at({}).status, "unknown");
});
