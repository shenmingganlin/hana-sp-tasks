import assert from "node:assert/strict";
import test from "node:test";
import { validateOrderCommand } from "../../sp-tasks/lib/order-contract.js";
import { validateCommand } from "../../sp-tasks/lib/bridge-protocol.js";

test("order contract accepts four contexts and protects TODAY/INBOX", () => {
  for (const contextType of ["project", "task", "backlog", "tag"]) {
    assert.deepEqual(validateOrderCommand("taskOrder.update", { contextType, contextId: "x", taskIds: ["a", "b"], expectedTaskIds: ["b", "a"] }),
      { contextType, contextId: "x", taskIds: ["a", "b"], expectedTaskIds: ["b", "a"] });
  }
  assert.throws(() => validateOrderCommand("taskOrder.update", { contextType: "tag", contextId: "TODAY", taskIds: ["a"], expectedTaskIds: ["a"] }), (e) => e.code === "SP_BAD_INPUT");
  assert.throws(() => validateOrderCommand("taskOrder.update", { contextType: "backlog", contextId: "INBOX_PROJECT", taskIds: ["a"], expectedTaskIds: ["a"] }), (e) => e.code === "SP_BAD_INPUT");
  assert.throws(() => validateOrderCommand("taskOrder.update", { contextType: "tag", contextId: "t", taskIds: ["a"], expectedTaskIds: ["a", "b"] }), (e) => e.code === "SP_BAD_INPUT");
  assert.throws(() => validateOrderCommand("taskOrder.update", { contextType: "backlog", contextId: "p", taskIds: ["a", "a"], expectedTaskIds: ["a", "a"] }), (e) => e.code === "SP_BAD_INPUT");
  assert.throws(() => validateOrderCommand("taskOrder.update", { contextType: "tag", contextId: "../t", taskIds: ["a"], expectedTaskIds: ["a"] }), (e) => e.code === "SP_BAD_INPUT");
  assert.deepEqual(validateCommand("taskOrder.list", { contextType: "tag", contextId: "t1" }), { op: "taskOrder.list", args: { contextType: "tag", contextId: "t1" } });
});

test("the inbox main list cannot be reordered through the project context", () => {
  // 文档和能力目录都写「TODAY/INBOX 不可重排」。原来只挡了 tag/TODAY 与 backlog/INBOX，
  // project + INBOX_PROJECT 能一路走到 reorderTasks，等于声明了保护却没落实。
  const inbox = { contextType: "project", contextId: "INBOX_PROJECT", taskIds: ["b", "a"], expectedTaskIds: ["a", "b"] };
  assert.throws(() => validateOrderCommand("taskOrder.update", inbox), (error) => error.code === "SP_BAD_INPUT" && /收件箱/.test(error.message));
  assert.throws(() => validateCommand("taskOrder.update", inbox), (error) => error.code === "SP_BRIDGE_BAD_INPUT");
  // 只读排序仍然可以看，不然用户连当前顺序都查不到。
  assert.deepEqual(validateOrderCommand("taskOrder.list", { contextType: "project", contextId: "INBOX_PROJECT" }),
    { contextType: "project", contextId: "INBOX_PROJECT" });
});
