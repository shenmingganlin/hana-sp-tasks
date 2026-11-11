const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const error = (message) => { throw Object.assign(new Error(message), { code: "SP_BAD_INPUT" }); };
// 和 bridge-protocol 的 text() 保持同一套约束：控制字符会让错误信息在日志里错乱，
// 也让「同一个 ID」在两边看起来不同。
const exactId = (value) => typeof value === "string" && value.length > 0 && value.length <= 240 && value === value.trim() && value !== "." && value !== ".." && !/[\\/\u0000-\u001f\u007f]/.test(value);

export function validateProjectArchiveCommand(args) {
  if (!record(args)) error("参数必须是对象。");
  if (Object.keys(args).some((key) => !["projectId", "expectedTitle", "archived"].includes(key))) error("不支持的参数。");
  if (!exactId(args.projectId)) error("projectId 必须是精确 ID。");
  if (typeof args.expectedTitle !== "string" || !args.expectedTitle.trim() || args.expectedTitle.length > 240 || /[\u0000-\u001f\u007f]/.test(args.expectedTitle)) error("expectedTitle 必须是非空单行字符串。");
  if (typeof args.archived !== "boolean") error("archived 必须是布尔值。");
  return { projectId: args.projectId, expectedTitle: args.expectedTitle, archived: args.archived };
}
