import assert from "node:assert/strict";
import test from "node:test";
import { createUiAutomation, projectUiProbe } from "../../sp-tasks/lib/ui-automation.js";
import { registerUiAutomationTools } from "../../sp-tasks/lib/ui-automation-tools.js";

const probe = {
  appVersion: "19.3.1", language: "zh-CN", supported: true,
  selectors: [{ id: "appRoot", selector: "app-root", fallbacks: [], required: true, testedVersions: ["19.3.1"], group: "core", found: true, usedSelector: "app-root" }],
  missing: [], missingGroups: [],
};

test("probe projection derives missing and missingGroups and rejects malformed reports", () => {
  assert.deepEqual(projectUiProbe(probe), probe);
  const inconsistent = { ...probe, missing: ["appRoot"] };
  assert.throws(() => projectUiProbe(inconsistent), (error) => error.code === "SP_BRIDGE_BAD_RESPONSE");
  for (const bad of [null, {}, { ...probe, selectors: "x" }, { ...probe, missing: [1] }, { ...probe, appVersion: 1 }]) {
    assert.throws(() => projectUiProbe(bad), (error) => error.code === "SP_BRIDGE_BAD_RESPONSE");
  }
});

test("optional selectors that are missing on screen do not count as missing groups", () => {
  // 真机上专注遮罩、新增任务栏、详情面板这些页面本来就不在主界面 DOM 里，
  // 它们缺的是 required:false 的 selector。插件因此回 missingGroups: []，
  // 宿主若把它当成「分组缺失」，每次探测都会报格式不一致。
  const optionalOnly = {
    appVersion: "19.3.1", language: "zh", supported: true,
    selectors: [
      { id: "appRoot", selector: "app-root", fallbacks: [], required: true, testedVersions: ["19.3.1"], group: "core", found: true, usedSelector: "app-root" },
      { id: "focusOverlay", selector: "focus-mode-overlay", fallbacks: [], required: false, testedVersions: ["19.3.1"], group: "focus", found: false, usedSelector: null },
      { id: "habitsPage", selector: "habit-page", fallbacks: ["habit-tracker"], required: false, testedVersions: ["19.3.1"], group: "habits", found: false, usedSelector: null },
    ],
    missing: ["focusOverlay", "habitsPage"], missingGroups: [],
  };
  assert.deepEqual(projectUiProbe(optionalOnly), optionalOnly);
  // 但必需 selector 缺失时，分组必须报出来——这正是能力目录降级的依据。
  const requiredMissing = {
    ...optionalOnly,
    selectors: [{ id: "appRoot", selector: "app-root", fallbacks: [], required: true, testedVersions: ["19.3.1"], group: "core", found: false, usedSelector: null }],
    missing: ["appRoot"], missingGroups: ["core"],
  };
  assert.deepEqual(projectUiProbe(requiredMissing), requiredMissing);
  assert.throws(() => projectUiProbe({ ...requiredMissing, missingGroups: [] }), (error) => error.code === "SP_BRIDGE_BAD_RESPONSE");
});

test("configure always syncs the real boolean and probe reads the report", async () => {
  const calls = [];
  const bridge = { execute: async (op, args) => { calls.push([op, args]); return op === "ui.probe" ? probe : { enabled: args.enabled }; } };
  const gate = createUiAutomation({ bridge });
  assert.equal(gate.enabled({ enableUiAutomation: true }), true);
  assert.equal(gate.enabled({ enableUiAutomation: false }), false);
  await gate.configure({ enableUiAutomation: false });
  await gate.configure({ enableUiAutomation: true });
  assert.deepEqual(calls, [["ui.configure", { enabled: false }], ["ui.configure", { enabled: true }]]);
  assert.deepEqual(await gate.probe(), probe);
});

test("registered tool uses cfg, checks connection and version, and never crashes on old plugins", async () => {
  const tools = new Map();
  const calls = [];
  let status = { enabled: true, running: true, connected: true, available: true, accepting: true, stopping: false, protocol: 1, pluginVersion: "0.7.0" };
  const sdk = { tools: { register: async (tool) => { tools.set(tool.name, tool); } } };
  const bridge = {
    status: async () => status,
    execute: async (op, args) => { calls.push([op, args]); return op === "ui.probe" ? probe : { enabled: args.enabled }; },
  };
  const cfg = { enableUiAutomation: true };
  await registerUiAutomationTools(sdk, { bridge, guard: (work) => async (args) => work(args, cfg), ok: (data) => ({ ok: true, ...data }) });
  const tool = tools.get("sp_tasks_ui_automation");
  assert.deepEqual(await tool.execute({ action: "status" }), { ok: true, enabled: true, bridge: status, probe });
  assert.deepEqual(calls, [["ui.probe", {}]]);
  status = { ...status, pluginVersion: "0.6.0" };
  const old = await tool.execute({ action: "status" });
  assert.equal(old.ok, true);
  assert.equal(old.probe, null);
  assert.equal(old.note.includes("0.7.0"), true);
});

test("the switch being off means no configure and no DOM probe at all", async () => {
  // 设置页写着「已关闭，所有界面操作都会被拒绝」。关闭时还去探测 DOM，
  // 既违背这个承诺，也让「默认关闭」失去意义。
  const tools = new Map();
  const calls = [];
  const sdk = { tools: { register: async (tool) => { tools.set(tool.name, tool); } } };
  const status = { enabled: true, running: true, connected: true, available: true, accepting: true, stopping: false, protocol: 1, pluginVersion: "0.7.0" };
  const bridge = {
    status: async () => status,
    execute: async (op, args) => { calls.push([op, args]); return op === "ui.probe" ? probe : { enabled: args.enabled }; },
  };
  const cfg = { enableUiAutomation: false };
  await registerUiAutomationTools(sdk, { bridge, guard: (work) => async (args) => work(args, cfg), ok: (data) => ({ ok: true, ...data }) });
  const result = await tools.get("sp_tasks_ui_automation").execute({ action: "status" });
  assert.equal(result.ok, true);
  assert.equal(result.enabled, false);
  assert.equal(result.probe, null);
  assert.match(result.note, /关闭/);
  assert.deepEqual(calls, []);
});
