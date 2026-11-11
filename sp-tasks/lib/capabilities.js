import { SpError } from "./sp.js";
import { registerAppTool } from "./tool-registration.js";
import { projectPairing } from "./pairing-state.js";

/** Oldest extension with every released capability except file attachments. Versions at or above it are compatible. */
export const RECOMMENDED_PLUGIN_VERSION = "0.7.0";
/** The extension shipped in assets/companion. 0.8.1 preserves the 0.8.0 file attachment interface. */
export const BUNDLED_PLUGIN_VERSION = "0.8.1";
export const RUNTIME_PERMISSIONS = ["app/runtime.execute", "app/runtime.native", "app/runtime.local-machine", "app/runtime.network"];

export function versionAtLeast(version, minimum) {
  const parse = (value) => typeof value === "string" && /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:\+[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*)?$/.test(value)
    ? value.split("+")[0].split(".").map(Number) : null;
  const actual = parse(version), required = parse(minimum);
  if (!actual || !required || !actual.every(Number.isSafeInteger) || !required.every(Number.isSafeInteger)) return false;
  for (let index = 0; index < 3; index++) {
    if (actual[index] !== required[index]) return actual[index] > required[index];
  }
  return true;
}

const BASE_CAPABILITIES = [
  { id: "tasks", label: "任务与排期", requires: "rest", tools: ["sp_tasks_overview", "sp_tasks_search", "sp_tasks_get", "sp_tasks_create", "sp_tasks_update", "sp_tasks_context"], description: "查询、新建、批量修改、子任务、项目归属、标签、计划日与真正截止日。" },
  { id: "time", label: "计时与工时", requires: "rest", tools: ["sp_tasks_timer", "sp_tasks_log_time"], description: "开始或停止计时，查询当前计时，按日补记或覆盖工时。" },
  { id: "archive", label: "归档与恢复记录", requires: "rest", tools: ["sp_tasks_manage"], description: "整树归档、恢复、查询恢复进度、继续修复与明确删除；精确保全历史完成时间另需扩展连接。" },
  { id: "repeat", label: "重复任务", requires: "rest", tools: ["sp_tasks_repeat"], description: "已有任务的重复日程、自定义周期与星期、暂停、恢复和取消规则。" },
  { id: "notes", label: "独立笔记", requires: "rest", tools: ["sp_tasks_notes"], description: "查询、新建、修改、移动、固定到今天和删除笔记。" },
  { id: "planned_schedule", label: "按天查看计划", requires: "rest", tools: ["sp_tasks_search"], description: "查某一天排了哪些任务（今天/明天/下周三/具体日期），按计划执行日与计划时刻判断，日界跟随任务台设置。计划执行（dueDay/dueWithTime）与真正截止（deadlineDay/deadlineWithTime）是两组独立字段：前者是「打算哪天做」，后者是「最晚何时必须完成」。" },
  { id: "counter_values", label: "习惯与计数值", requires: "rest", tools: ["sp_tasks_counters"], description: "读取已有计数器，设置某日数值或累加今天。" },
  { id: "projects", label: "项目管理", requires: "bridge", minimumPluginVersion: "0.1.0", tools: ["sp_tasks_projects"], description: "新建、改名、颜色、图标、积压区、菜单显示；明确确认后可级联删除。" },
  { id: "tags", label: "标签管理", requires: "bridge", minimumPluginVersion: "0.1.0", tools: ["sp_tasks_tags"], description: "新建、改名、颜色和图标；任务标签关联使用任务修改工具。" },
  { id: "completion", label: "精确恢复完成时间", requires: "bridge", minimumPluginVersion: "0.2.0", tools: ["sp_tasks_manage"], description: "依据归档前记录保全历史完成时间和不做分类；需通过任务状态和副作用检查。" },
  { id: "project_archive", label: "项目归档与恢复", requires: "bridge", minimumPluginVersion: "0.7.0", tools: ["sp_tasks_projects"], description: "把项目从菜单归档或恢复；收件箱不能归档；恢复时尽力清掉完成标记。" },
  { id: "tag_delete", label: "删除标签", requires: "unsupported", blocker: "public_api", tools: [], description: "SP 19.3.1 的公开插件 API 没有 deleteTag；仍可从任务移除标签关联。" },
  { id: "counter_create", label: "新建计数器", requires: "unsupported", blocker: "upstream_bug", tools: [], description: "SP 19.3.1 的公开创建分支缺少完整持久化记录，无法保证重放或同步后的结果；请在 SP 界面创建。" },
  { id: "advanced_repeat", label: "重复模板高级字段", requires: "unsupported", blocker: "public_api", tools: [], description: "模板标题、提醒、时刻等不在 REST 更新白名单内，公开插件 API 也没有相应更新方法。" },
  { id: "focus_session", label: "番茄钟运行控制", requires: "unsupported", blocker: "public_api", tools: [], description: "可查看专注状态和修改默认参数，但 SP 19.3.1 的公开 REST 只读专注状态，插件 action 白名单未开放专注会话的开始、暂停、取消或完成。任务计时与番茄钟会话是不同操作。" },
  { id: "countdown_start", label: "启动重复倒计时提醒", requires: "unsupported", blocker: "public_api", tools: [], description: "公开 toggleSimpleCounter 只切换 isOn，不初始化本机倒计时；要真正启动得走界面阶段按钮，不属于 API 能保证的范围。已有倒计时可通过计数器控制工具暂停。" },
  { id: "boards", label: "看板与列配置", requires: "unsupported", blocker: "public_api", tools: [], description: "SP 19.3.1 的看板是独立数据模块，公开 getAppState 不包含看板，插件没有看板方法且 action 不在白名单内。项目和标签操作不等于管理看板列。" },
  { id: "ui_state", label: "面板显示状态读取", requires: "unsupported", blocker: "public_api", tools: [], description: "界面命令已开放，但 SP 公开快照没有 layout 或专注覆盖层状态；只能确认命令提交，不能自动读回确认画面。" },
  { id: "global_settings", label: "其余偏好与日界线", requires: "bridge", minimumPluginVersion: "0.7.0", tools: ["sp_tasks_preferences"], description: "日界线（misc.startOfNextDayTime，任务台同时改用同一起点）和本地化（不含界面语言）；其余字段仍在后续阶段。" },
  // 七个界面开关从扩展 0.7.0 起就能读写，但只在 SP 20 才有意义。
  // 单独列一条，是为了让模型看出「能切开关」和「能读写看板数据」是两回事：
  // 看板配置在 SP 自己的 boards.boardCfgs 里，插件 API 和 REST 都没开放。
  { id: "sp20_features", label: "SP 20 界面功能开关", requires: "bridge", minimumPluginVersion: "0.7.0", minimumSpVersion: "20.0.0", tools: ["sp_tasks_preferences"], description: "读写 SP 20 的七个界面功能开关（看板、习惯、专注模式、计划器、日程面板、工单面板、结束一天），走 preferences 的 appFeatures 分区。只切换界面显示，不改任何任务或看板数据。看板本身的列配置在 SP 的 boards.boardCfgs 里，公开插件 API 和 REST 都没有开放，任务台读不到也改不了；习惯没有独立实体，只是带重复规则的任务。SP 19 没有这个分区，读不到时按 SP 版本不符处理。" },
  { id: "ui_automation", label: "实验性界面自动化", requires: "ui", selectorGroup: "core", minimumPluginVersion: "0.7.0", tools: ["sp_tasks_ui_automation"], description: "只读探测 SP 页面结构；打开设置后才会执行有限界面操作。依赖 SP 版本，选择器缺失时明确不可用。" },
  { id: "file_attachments", label: "任务文件附件", requires: "bridge", minimumPluginVersion: "0.8.0", tools: ["sp_tasks_attachments"], description: "把非 UNC 绝对路径作为 FILE 附件元数据挂到活动任务，或按 ID 移除。不解析或探测目标，不保证存在、普通文件、大小或可读性；缺失、目录或大文件路径也可能保存，是否可用由用户主动在 SP 打开时确认。只记录路径元数据：不上传、不读取内容、不打开、不删除文件；路径在同一台设备上有效，同步到 Android 后失效。SP 会拒绝用系统默认程序打开可执行后缀。行形状已对照 SP 19.3.1 的 typia 校验器确认可接受，但界面显示与点击打开尚未在真机验收。图片附件仍未开放。" },
  { id: "image_attachments", label: "任务图片附件", requires: "not_implemented", tools: [], description: "SP 的图片附件通常指向 indexeddb://clipboard-images/ 里的本地记录，用普通路径写 IMG 很可能显示为裂图；需要先在真机确认渲染路径再接入。链接和文件附件已开放，且都会保留已有图片附件。" },
  { id: "additional_order", label: "更多列表排序", requires: "bridge", minimumPluginVersion: "0.7.0", tools: ["sp_tasks_workspace"], description: "项目普通列表、父任务子列表、积压区和标签视图都可按完整集合重排；标签只改顺序，不改成员；TODAY/INBOX 不可重排。" },
];

function usable(bridge) {
  return bridge?.enabled === true && bridge?.running === true && projectPairing(bridge).connected &&
    bridge?.available !== false && bridge?.accepting !== false && bridge?.stopping !== true && !bridge?.error && bridge?.protocol === 1;
}

export function bridgeCompatibility(bridge) {
  let state = "disconnected";
  if (bridge?.available === false) state = "unavailable";
  else if (usable(bridge)) state = versionAtLeast(bridge.pluginVersion, RECOMMENDED_PLUGIN_VERSION) ? "compatible"
    : versionAtLeast(bridge.pluginVersion, "0.0.0") ? "outdated" : "unknown";
  const updateAvailable = state === "compatible" && !versionAtLeast(bridge.pluginVersion, BUNDLED_PLUGIN_VERSION);
  return { state, connectedVersion: bridge?.pluginVersion ?? null, requiredVersion: RECOMMENDED_PLUGIN_VERSION, latestVersion: BUNDLED_PLUGIN_VERSION, updateAvailable };
}

function withEvidence(output, bridge, now = Date.now()) {
  if (!["bridge", "ui"].includes(output.requires)) return output;
  const ageMs = Number.isSafeInteger(bridge?.lastSeen) && bridge.lastSeen >= 0 && now >= bridge.lastSeen ? now - bridge.lastSeen : null;
  const pairing = projectPairing(bridge, { now });
  const state = output.status === "ready" ? "ready" : output.status === "unknown" ? "unknown"
    : pairing.state === "stale" ? "stale" : "blocked";
  return { ...output, evidence: { state,
    source: output.status === "unknown" ? output.id === "sp20_features" ? "sp-feature-probe" : "ui-probe" : "plugin-lease",
    ageMs, blocker: state === "ready" ? null : output.status,
    remediation: state === "ready" ? null : output.reason || "请检查 SP 扩展连接。" } };
}

export function capabilityCatalog(bridge, extensions = [], options = {}) {
  const pending = (item) => ["unsupported", "not_implemented"].includes(item.requires);
  const items = [...BASE_CAPABILITIES.filter((item) => !pending(item)), ...extensions,
    ...BASE_CAPABILITIES.filter(pending)];
  return items.map((item) => {
    if (item.requires === "not_implemented") return { ...item, available: false, status: "not_implemented", reason: item.description };
    if (item.requires === "unsupported") return { ...item, available: false, status: "unsupported", reason: item.description };
    if (item.requires === "rest") return { ...item, available: true, status: "rest", reason: "功能已开放；实际连接请通过任务台设置中的 REST 检测确认。" };
    if (!usable(bridge)) return { ...item, available: false, status: "needs_pairing", reason: "在任务台设置安装并配对 SP 扩展，确认连接正常后使用。" };
    if (!versionAtLeast(bridge.pluginVersion, item.minimumPluginVersion)) return { ...item, available: false, status: "needs_upgrade", reason: `需要 SP 扩展 ${item.minimumPluginVersion} 或以上稳定版本，请从任务台设置下载更新。` };
    // SP 版本不是从版本号猜的（SP 没有任何版本查询接口），而是按特征探测：
    // appFeatures 分区读得到就是 SP 20+。探针说没有时，问题在 SP 不在扩展，
    // 让用户去更新扩展是错的——他可能已经是最新扩展了。
    if (item.minimumSpVersion && options.sp20Features === undefined) {
      return { ...item, available: false, status: "unknown", reason: "尚未确认当前 SP 是否提供此功能分区；请保持 SP 运行并重新检查。" };
    }
    if (item.minimumSpVersion && options.sp20Features === false) {
      return { ...item, available: false, status: "needs_sp_update", reason: `需要 SP ${item.minimumSpVersion} 或更新版本；当前 SP 没有这个功能分区。` };
    }
    if (item.requires === "ui") {
      // 轻量连接读取没有探查开关状态：未知不能写成「需开启」。
      if (options.uiAutomationKnown === false) return { ...item, available: false, status: "unknown", reason: "尚未核实界面自动化开关；稍后重新检查。" };
      if (options.uiAutomationEnabled !== true) return { ...item, available: false, status: "needs_setting", reason: "在任务台设置中打开「允许实验性界面自动化」。" };
      // 选择器表按具体 SP 版本登记。探针说这个版本没测过时，即使选择器全部命中也不能算可用：
      // 页面结构可能已经变了，只是还没撞上已知的那几个。
      if (options.uiSupported === false || options.uiSupported === true && Array.isArray(options.uiMissingGroups) && options.uiMissingGroups.includes(item.selectorGroup)) {
        return { ...item, available: false, status: "needs_sp_update", reason: "SP 页面结构未在本版本验证或选择器缺失，请先运行界面探针并更新 SP 扩展。" };
      }
      if (options.uiSupported !== true) return { ...item, available: false, status: "unknown", reason: "尚未取得 SP 页面探针结果，请保持 SP 运行并重新检查。" };
    }
    return { ...item, available: true, status: "ready" };
  }).map((output) => withEvidence(output, bridge));
}

export async function registerCapabilityTool(sdk, { setup, guard, ok }) {
  await registerAppTool(sdk, {
    name: "sp_tasks_capabilities",
    description: "只读查看任务台版本、内置 SP 扩展版本、连接与版本兼容性，以及已开放功能、尚未实现的功能和 SP API/持久化限制。not_implemented 表示任务台未接入，不能说成 SP 不支持或权限不足；unsupported 的 blocker 区分 public_api 与 upstream_bug。回答任务台/SP 能做什么、其权限够不够或为何不能执行某项任务台操作时先用本工具；不用于其他应用或一般助手能力查询。REST 功能标记可用表示已开放，实际连接另需诊断。不会启动服务、修改 SP 或返回配对码。",
    parameters: { type: "object", additionalProperties: false, properties: {} },
    execute: guard(async (args) => {
      if (!args || typeof args !== "object" || Array.isArray(args)) throw new SpError("SP_BAD_INPUT", "参数必须是对象。");
      if (Object.keys(args).length) throw new SpError("SP_BAD_INPUT", `此工具不接受参数 ${Object.keys(args).join("、")}。`);
      return ok(await setup());
    }),
  });
}
