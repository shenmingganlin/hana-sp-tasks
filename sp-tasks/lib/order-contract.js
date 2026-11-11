export const ORDER_CONTEXTS = Object.freeze(["project", "task", "backlog", "tag"]);
const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const error = (message) => { throw Object.assign(new Error(message), { code: "SP_BAD_INPUT" }); };
// 和 bridge-protocol 的 text() 保持同一套约束：控制字符会让错误信息在日志里错乱，
// 也让「同一个 ID」在两边看起来不同。
const exactId = (value) => typeof value === "string" && value.length > 0 && value.length <= 240 && value === value.trim() && value !== "." && value !== ".." && !/[\\/\u0000-\u001f\u007f]/.test(value);

export function validateOrderCommand(op, args) {
  if (!["taskOrder.list", "taskOrder.update"].includes(op)) error("不支持的排序操作。");
  if (!record(args)) error("参数必须是对象。");
  const allowed = op === "taskOrder.list" ? ["contextType", "contextId"] : ["contextType", "contextId", "taskIds", "expectedTaskIds"];
  if (Object.keys(args).some((key) => !allowed.includes(key))) error("不支持的参数。");
  if (!ORDER_CONTEXTS.includes(args.contextType)) error("contextType 必须是 project / task / backlog / tag。");
  if (!exactId(args.contextId)) error("contextId 必须是精确 ID。");
  if (args.contextType === "tag" && args.contextId === "TODAY") error("TODAY 不能重排。");
  if (args.contextType === "backlog" && args.contextId === "INBOX_PROJECT") error("收件箱没有积压区。");
  if (op === "taskOrder.list") return { contextType: args.contextType, contextId: args.contextId };
  // 收件箱主列表也不能重排：文档、能力目录和其余写入路径都把它当内置对象保护。
  // 只挡 update；list 仍然可读，否则用户连当前顺序都查不到。
  if (args.contextType === "project" && args.contextId === "INBOX_PROJECT") error("收件箱的主列表不能重排。");
  const list = (value) => {
    if (!Array.isArray(value) || value.length > 200 || new Set(value).size !== value.length || value.some((id) => !exactId(id))) error("taskIds 必须是至多 200 个唯一精确 ID。");
    return [...value];
  };
  const taskIds = list(args.taskIds), expectedTaskIds = list(args.expectedTaskIds);
  if (taskIds.length !== expectedTaskIds.length || taskIds.some((id) => !expectedTaskIds.includes(id))) error("排序必须保留完整任务集合。");
  return { contextType: args.contextType, contextId: args.contextId, taskIds, expectedTaskIds };
}
