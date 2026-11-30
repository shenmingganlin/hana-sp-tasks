/** Read-only, bounded recovery hints. Actions never authorize a host or SP mutation. */
export function projectRecovery({ bridge, pairing, requirements, compatibility }) {
  const code = bridge?.error?.code;
  // A transition in flight owns the current answer: any error on the snapshot is
  // stale, and telling the user to check permissions here is a false diagnosis.
  if (bridge?.transitioning === true) {
    return { kind: "starting", title: "桥接正在启动", detail: "首次启动可能需要一分钟；会自动检查，无需再次点击。", action: "wait" };
  }
  if (code === "APP_RUNTIME_NATIVE_IDENTITY_NOT_READY" || requirements?.nativeIdentity === "not-ready") {
    return { kind: "host", title: "native 身份未就绪",
      detail: "Hana 明确报告 native 身份未就绪。可复制诊断请助手核实官方身份状态，确认需要后再授权处理；原配对保留。", action: "hana-help" };
  }
  if (code === "APP_RUNTIME_SANDBOX_UNAVAILABLE") {
    return { kind: "host", title: "Hana 运行环境未就绪",
      detail: "Hana 未能提供所选模式的运行环境，具体原因尚未确认。可复制诊断请助手排查；现有配对保留，无需先重新配对。", action: "hana-help" };
  }
  if (code === "APP_RUNTIME_LOCAL_MACHINE_DENIED" || code === "APP_RUNTIME_NATIVE_DENIED") {
    const profile = code === "APP_RUNTIME_LOCAL_MACHINE_DENIED" ? "local-machine" : "native";
    return { kind: "host", title: `${profile} 运行权限未授予`,
      detail: `请在 Hana 中检查任务台的 app/runtime.${profile} 授权；不会自动切换模式。`, action: "hana-help" };
  }
  if (code === "SP_BRIDGE_STOP_UNCONFIRMED" || code === "SP_BRIDGE_STOPPING" || bridge?.stopping) {
    return { kind: "stop", title: "旧桥接尚未确认停止",
      detail: "暂不能切换运行模式，请稍后重新检查。", action: "wait" };
  }
  if (code === "SP_BRIDGE_RUNTIME_CONFLICT" || code === "SP_BRIDGE_PORT_IN_USE") {
    return { kind: "conflict", title: "桥接运行状态冲突",
      detail: "请查看 Hana 官方运行诊断；任务台不会接管或结束其他进程。", action: "inspect" };
  }
  if (bridge?.runtimeState === "starting" || code === "SP_BRIDGE_STARTING") {
    return { kind: "starting", title: "桥接正在启动", detail: "首次启动可能需要一分钟。", action: "wait" };
  }
  // Enabled, not running, and no recorded failure: the start has not produced a
  // verdict yet. Report that honestly instead of sending the user to permissions.
  if (bridge?.enabled === true && bridge?.running === false && !bridge.error && !bridge.stopping) {
    return { kind: "starting", title: "桥接正在启动", detail: "尚未收到启动结果；会自动检查，无需再次点击。", action: "wait" };
  }
  if (compatibility?.state === "outdated") {
    return { kind: "plugin-version", title: "配套扩展版本不兼容",
      detail: "请由你在 SP 中安装任务台提供的扩展包。", action: "download" };
  }
  if (pairing?.state === "stale") {
    return { kind: "stale", title: "SP 扩展连接已失效",
      detail: "请打开 SP 并重新检查连接。", action: "inspect" };
  }
  if (bridge?.available === false) {
    return { kind: "host", title: "Hana 托管运行接口不可用",
      detail: "请按 Hana 官方说明检查版本及运行授权。", action: "hana-help" };
  }
  if (pairing?.state === "disabled") {
    return { kind: "disabled", title: "扩展桥接已停用",
      detail: "原配对凭据已保留。可重新启用；基础任务功能不受影响。", action: "pair" };
  }
  if (!bridge?.enabled || pairing?.state === "unpaired") {
    return { kind: "unpaired", title: "尚未配对 SP",
      detail: "请先启用任务台桥接，再由你在 SP 中输入配对码。", action: "pair" };
  }
  if (bridge.running && pairing?.state === "waiting") {
    return { kind: "plugin", title: "等待 SP 扩展连接",
      detail: "请在 SP 中安装并启用配套扩展，再输入配对码。", action: "pair" };
  }
  if (pairing?.state === "connected" && compatibility?.state === "compatible") {
    return { kind: "connected", title: "SP 扩展已连接", detail: "连接基于最近一次认证轮询。", action: "none" };
  }
  return { kind: "offline", title: "连接尚未就绪", detail: "请检查 SP 扩展和 Hana 授权。", action: "inspect" };
}
