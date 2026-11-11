import { registerAppTool } from "./tool-registration.js";
import { createUiAutomation } from "./ui-automation.js";
import { versionAtLeast } from "./capabilities.js";
import { SpError } from "./sp.js";

export async function registerUiAutomationTools(sdk, { bridge, guard, ok }) {
  const automation = createUiAutomation({ bridge });
  await registerAppTool(sdk, {
    name: "sp_tasks_ui_automation",
    description: "只读检查实验性界面自动化：status 返回设置开关、桥接状态和 SP 页面探针；probe 强制重新探测。默认关闭；打开后任务台才能在 SP 自己的界面里执行有限操作。探针只读 DOM，不点击、不改数据。需要 SP 扩展 0.7.0；缺少 selector 时返回缺失列表，不猜测。",
    parameters: { type: "object", additionalProperties: false, required: ["action"], properties: { action: { type: "string", enum: ["status", "probe"] } } },
    execute: guard(async (args, cfg) => {
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new SpError("SP_BAD_INPUT", "参数必须是对象。");
      const extra = Object.keys(args).filter((key) => key !== "action");
      if (extra.length) throw new SpError("SP_BAD_INPUT", `此工具不接受参数 ${extra.join("、")}。`);
      if (!["status", "probe"].includes(args.action)) throw new SpError("SP_BAD_INPUT", "action 必须是 status 或 probe。");
      const status = await bridge.status().catch(() => null);
      const connected = status?.enabled === true && status.running === true && status.connected === true &&
        status.available !== false && status.accepting !== false && status.stopping !== true && !status.error && status.protocol === 1;
      const enabled = cfg.enableUiAutomation === true;
      // 开关关闭时什么都不发：既不 configure，也不探测 DOM。设置页对用户说的是
      // 「已关闭，所有界面操作都会被拒绝」，这里必须做到同样的承诺。
      if (!enabled) {
        return ok({ enabled: false, bridge: status, probe: null, note: "实验性界面自动化已关闭；在任务台设置中打开后才会探测或操作 SP 页面。" });
      }
      const supported = connected && versionAtLeast(status.pluginVersion, "0.7.0");
      if (!supported) {
        return ok({ enabled, bridge: status, probe: null, note: connected ? "SP 扩展需要 0.7.0 或更新版本，界面探针不可用。" : "SP 配套扩展未连接，无法探测页面。" });
      }
      try {
        const probe = await automation.probe();
        return ok({ enabled, bridge: status, probe });
      } catch (error) {
        if (error?.code === "SP_UI_DISABLED") return ok({ enabled, bridge: status, probe: null, note: "SP 扩展尚未启用实验性界面功能；请在任务台设置中重新打开开关。" });
        throw error;
      }
    }),
  });
}
