import { validateUiAutomationCommand, requireUiAutomation, UI_AUTOMATION_ERRORS } from "../../../sp-tasks/lib/ui-automation-contract.js";
import { probeDocument, checkRequiredSelectors } from "./probe.mjs";

export async function executeUiAutomation(api, op, args, state, { fail }) {
  let input;
  try { input = validateUiAutomationCommand(op, args); }
  catch (error) { return fail(error.code || "SP_BAD_INPUT", error.message); }
  if (op === "ui.configure") {
    state.enabled = input.enabled === true;
    return { enabled: state.enabled };
  }
  // 探测本身是只读的，但仍然受开关约束：关闭时连页面结构都不该看。
  // 宿主在开关关闭时根本不会发这条命令，这里是第二道闸门。
  // 用 fail() 而不是直接抛，否则 companion 的 catch 会把它归类成 SP_PLUGIN_ERROR。
  try { requireUiAutomation(state); }
  catch (error) { return fail(error.code || UI_AUTOMATION_ERRORS.disabled, error.message); }
  const stateSnapshot = typeof api.getAppState === "function" ? await api.getAppState().catch(() => null) : null;
  const report = probeDocument(
    typeof document === "undefined" ? null : document,
    api?.cfg?.appVersion,
    stateSnapshot?.globalConfig?.localization?.lng,
  );
  if (op === "ui.probe") return report;
  checkRequiredSelectors(report, ["core"]);
  return fail("SP_UI_UNSUPPORTED", "This UI automation command is not implemented yet.");
}
