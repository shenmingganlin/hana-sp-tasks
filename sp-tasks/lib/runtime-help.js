/** Only allowlisted connection facts may enter the user-visible assistant prompt. */
export function buildRuntimeHelp({ version, bridge = {}, recovery, requirements = {} }) {
  if (recovery?.action !== "hana-help") return null;
  const platform = ["win32", "linux", "darwin"].includes(requirements.platform) ? requirements.platform : "未确认";
  const profile = ["native", "local-machine"].includes(bridge.desiredProfile) ? bridge.desiredProfile : "未确认";
  const observed = ["native", "local-machine"].includes(bridge.observedProfile) ? bridge.observedProfile : "未运行或未确认";
  const appVersion = typeof version === "string" && /^[A-Za-z0-9][A-Za-z0-9.+-]{0,79}$/.test(version) ? version : "未确认";
  const code = typeof bridge.error?.code === "string" && /^[A-Z][A-Z0-9_]{0,99}$/.test(bridge.error.code) ? bridge.error.code : "未确认";
  const fact = (value) => value === true ? "是" : value === false ? "否" : "未确认";
  const denied = ["APP_RUNTIME_NATIVE_DENIED", "APP_RUNTIME_LOCAL_MACHINE_DENIED"].includes(code);
  const windowsNative = platform === "win32" && profile === "native" && !denied;
  const steps = ["在 Hana 新对话粘贴下方求助文本，让助手先只读检查当前运行模式、应用授权和桥接状态。"];
  const diagnosis = [];
  if (denied) {
    const permission = code === "APP_RUNTIME_NATIVE_DENIED" ? "app/runtime.native" : "app/runtime.local-machine";
    steps.push(`先在 Hana 应用权限中核实 ${permission} 授权，再检查运行状态。`);
    diagnosis.push(`当前错误表示 ${permission} 授权未就绪，请核实对应应用权限；不能将权限拒绝等同于身份失效。`);
  } else if (windowsNative) {
    steps.push("若发生在 Hana 更新后，请助手检查官方 native 身份状态与 helper/broker 是否匹配；确认需要修复后，再由你批准官方管理员初始化。");
    diagnosis.push("在 Windows native 模式下，先阅读当前 Hana 随附指南，核实同一安装包的官方 hana-win-sandbox.exe、当前桌面 owner 和实际 canonical HANA_HOME，再执行只读 --native-identity-status 检查。",
      "仅当该检查明确报告身份未就绪，或 updated helper / Win32 1306 版本失配时，才按官方流程处理；确认确需修复并征得我的明确同意后，使用当前安装随附的官方 helper 对同一 owner 和 HANA_HOME 完成管理员初始化。无法代办 UAC 时给出已核实路径和参数的最小手动步骤。");
  } else {
    steps.push("请助手按当前系统和运行模式检查 Hana 官方诊断，先确认原因再处理。");
    diagnosis.push("先核实当前系统和运行模式，再查看对应的 Hana 官方诊断。不要把其他系统、local-machine 或未确认的模式套用为 Windows 身份问题。");
  }
  steps.push(bridge.enabled === true
    ? "处理后回到本页点「重试启动桥接」，再检查是否已连接；会沿用原配对。"
    : "处理后回到本页刷新；仅在你需要使用扩展时，按原流程启用桥接。");
  const prompt = [
    "请使用任务台安装与连接引导，排查我的任务台 / SP 扩展连接。先只读确认原因，再说明解决办法。",
    `诊断摘要：任务台 ${appVersion}；系统 ${platform}；当前选择的运行模式 ${profile}；实际运行模式 ${observed}；错误码 ${code}；已启用 ${fact(bridge.enabled)}；运行中 ${fact(bridge.running)}；已连接 ${fact(bridge.connected)}。`,
    "页面只确认 Hana 托管运行环境或授权需要检查，不能仅凭通用错误码认定是身份失效、更新失配或要求重新配对。请同时区分 SP 本地 REST API 和扩展桥接的状态。",
    ...diagnosis,
    "保留现有配置、配对和 SP 数据。不要重置令牌、自动切换运行模式或重装 SP；不要把配对码、REST/Hana 令牌、原始配置或完整日志发进聊天。任何系统身份或权限变更都先向我说明并取得明确同意。",
    "完成后重新只读核实 native / 当前模式就绪状态、桥接 running/connected 与本地 REST 状态；若宿主已恢复但桥接未启动，让我回设置页点「重试启动桥接」（仅已启用时），继续沿用原配对。区分已经验证和仍需我操作的步骤。",
  ].join("\n\n");
  return { steps, prompt };
}
