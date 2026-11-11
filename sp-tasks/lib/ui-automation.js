import { SpError } from "./sp.js";

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const bool = (value) => typeof value === "boolean";

export function projectUiProbe(value) {
  if (!record(value) ||
      value.appVersion !== null && typeof value.appVersion !== "string" ||
      value.language !== null && typeof value.language !== "string" ||
      typeof value.supported !== "boolean" ||
      !Array.isArray(value.selectors) || !Array.isArray(value.missing) || !Array.isArray(value.missingGroups) ||
      value.selectors.some((item) => !record(item) || typeof item.id !== "string" ||
        typeof item.selector !== "string" || !Array.isArray(item.fallbacks) ||
        !bool(item.required) || !Array.isArray(item.testedVersions) ||
        typeof item.group !== "string" || !bool(item.found) ||
        item.usedSelector !== null && typeof item.usedSelector !== "string") ||
      value.missing.some((item) => typeof item !== "string") ||
      value.missingGroups.some((item) => typeof item !== "string")) {
    throw new SpError("SP_BRIDGE_BAD_RESPONSE", "SP 扩展返回的界面探针格式不正确。");
  }
  const derivedMissing = value.selectors.filter((item) => !item.found).map((item) => item.id);
  if (JSON.stringify(derivedMissing) !== JSON.stringify(value.missing)) {
    throw new SpError("SP_BRIDGE_BAD_RESPONSE", "SP 扩展返回的缺失 selector 与明细不一致。");
  }
  // 缺失分组也要能从明细推出来：能力目录正是拿它决定「可用 / 需要更新 SP」，
  // 原样透传等于让插件单方面宣布自己可用。
  // 判定必须与插件侧一致：只有组内**必需** selector 缺失才算分组缺失。专注遮罩、
  // 新增任务栏、习惯页这些页面不在主界面 DOM 里是常态，把它们的可选 selector
  // 也算进去会让每次真机探测都报格式错误。
  const derivedGroups = [...new Set(value.selectors
    .filter((item) => item.required && !item.found)
    .map((item) => item.group))].sort();
  if (JSON.stringify(derivedGroups) !== JSON.stringify([...value.missingGroups].sort())) {
    throw new SpError("SP_BRIDGE_BAD_RESPONSE", "SP 扩展返回的缺失分组与 selector 明细不一致。");
  }
  return {
    appVersion: value.appVersion, language: value.language, supported: value.supported,
    selectors: value.selectors.map((item) => ({
      id: item.id, selector: item.selector, fallbacks: [...item.fallbacks], required: item.required,
      testedVersions: [...item.testedVersions], group: item.group, found: item.found, usedSelector: item.usedSelector,
    })),
    missing: [...value.missing], missingGroups: [...value.missingGroups],
  };
}

export function createUiAutomation({ bridge }) {
  return {
    enabled(cfg) { return cfg?.enableUiAutomation === true; },
    async configure(cfg) { await bridge.execute("ui.configure", { enabled: cfg?.enableUiAutomation === true }); },
    async probe() { return projectUiProbe(await bridge.execute("ui.probe", {})); },
  };
}
