import { SpError } from "./sp.js";

// Model-provided title/impact flags are consistency checks, not user approval.
// Use the host's trusted dialog for each destructive project/counter call.
export async function confirmDeletion(sdk, hostContext, { kind, id, title }) {
  const sessionPath = hostContext?.sessionPath;
  if (typeof sessionPath !== "string" || !sessionPath.trim() || typeof sdk.userInteraction?.ask !== "function") {
    throw new SpError("SP_DELETE_CONFIRMATION_UNAVAILABLE", "无法显示宿主删除确认，未执行删除。请在有效对话中重试，或在 SP 界面操作。");
  }
  const project = kind === "project";
  let answer;
  try {
    answer = await sdk.userInteraction.ask({
      sessionPath,
      title: project ? "永久删除项目" : "永久删除计数器",
      message: `${project ? "项目" : "计数器"}名称：${JSON.stringify(title)}\n精确 ID：${id}\n${project
        ? "将永久级联删除该项目及全部内容，包括活跃及归档任务、笔记和重复规则，并可能改变关联设置；归档内容无法完整预览。"
        : "将永久删除该计数器及全部已记录的历史数据。"}\n此操作不可撤销。是否确认删除？`,
      timeoutMs: 120000,
    });
  } catch {
    // Host failures can contain session details; do not forward their messages.
    throw new SpError("SP_DELETE_CONFIRMATION_UNAVAILABLE", "宿主删除确认未能完成，未执行删除。");
  }
  if (!answer || typeof answer !== "object" || Array.isArray(answer) || answer.action !== "confirmed") {
    throw new SpError("SP_DELETE_CANCELLED", "未收到用户确认，已取消删除。");
  }
}
