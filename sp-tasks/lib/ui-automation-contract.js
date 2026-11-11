// Shared by Hana and the SP plugin. No DOM or SP defaults belong here.
export const UI_AUTOMATION_OPS = Object.freeze(["ui.configure", "ui.probe"]);
export const READ_OPS = Object.freeze(["ui.probe"]);
export const UI_AUTOMATION_ERRORS = Object.freeze({
  disabled: "SP_UI_DISABLED",
  unsupported: "SP_UI_UNSUPPORTED",
  stateMismatch: "SP_UI_STATE_MISMATCH",
  notFound: "SP_UI_NOT_FOUND",
  timeout: "SP_UI_TIMEOUT",
  confirmRequired: "SP_UI_CONFIRM_REQUIRED",
  partial: "SP_UI_PARTIAL",
});
export const UI_VERIFICATION_LEVELS = Object.freeze(["verified", "submitted", "unverified", "partial", "outcomeUnknown"]);
export const isReadOp = (op) => typeof op === "string" && (op.endsWith(".list") || READ_OPS.includes(op));
const OPS = new Set(UI_AUTOMATION_OPS);
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const error = (code, message) => { throw Object.assign(new Error(message), { code }); };

export function validateUiAutomationCommand(op, args) {
  if (!OPS.has(op)) error("SP_BAD_INPUT", "Unsupported UI automation operation.");
  if (!record(args)) error("SP_BAD_INPUT", "UI automation arguments must be an object.");
  const keys = Object.keys(args);
  if (op === "ui.configure") {
    if (keys.length !== 1 || keys[0] !== "enabled" || typeof args.enabled !== "boolean") {
      error("SP_BAD_INPUT", "ui.configure requires enabled:boolean.");
    }
    return { enabled: args.enabled };
  }
  if (keys.length) error("SP_BAD_INPUT", "ui.probe takes no arguments.");
  return {};
}

export function requireUiAutomation(state) {
  if (state?.enabled !== true) error(UI_AUTOMATION_ERRORS.disabled, "UI automation is disabled in the Task Desk settings.");
}
