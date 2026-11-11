import { SpError } from "./sp.js";
import { invalidateNotice } from "./notice.js";
import { registerAppTool } from "./tool-registration.js";
import { versionAtLeast } from "./capabilities.js";
import { ATTACHMENT_URL_LIMIT, ATTACHMENT_PATH_LIMIT, ATTACHMENT_TITLE_LIMIT, attachmentExactId, validateAttachmentCommand, projectAttachmentSnapshot } from "./attachments-contract.js";

export const ATTACHMENT_CAPABILITIES = [
  // 链接附件从 0.5.0 就可用。文件附件是同一个工具的另一半，要 0.8.0 的扩展，
  // 那条能力登记在 capabilities.js 的目录里，版本门按 kind 分开判断。
  { id: "task_attachments", label: "任务链接附件", description: "查看、添加和移除活动任务的 HTTP/HTTPS 链接附件，以完整附件版本校验防止覆盖新改动，保留文件、图片等其他附件。不上传、下载、打开链接或删除文件。", requires: "bridge", minimumPluginVersion: "0.5.0", tools: ["sp_tasks_attachments"] },
];

function attachmentResponseError(writing) {
  const error = new SpError("SP_BRIDGE_BAD_RESPONSE", "SP 扩展未确认完整的附件结果，请先 list 查询，不要自动重试写入。");
  if (writing) error.outcomeUnknown = true;
  throw error;
}
function attachmentCallError(cause, kind) {
  const code = typeof cause?.code === "string" && /^SP_[A-Z0-9_]{1,96}$/.test(cause.code) ? cause.code : "SP_BRIDGE_ERROR";
  // 插件只回一个 DUPLICATE，但它背后的对象完全不同：链接比的是规范化 URL，
  // 文件比的是路径。让用户去查错的那个只会更糊涂，所以按 kind 分开说。
  const duplicate = kind === "file"
    ? "任务已有指向同一路径的文件附件（大小写与斜杠写法不敏感）；请先 list 确认，不会自动添加副本。"
    : "任务已有相同规范化 URL 的链接；请先 list 确认，不会自动添加副本。";
  const messages = {
    SP_ATTACHMENT_CONFLICT: "附件已被修改，请重新 list 后再决定是否更新。",
    SP_ATTACHMENT_DUPLICATE: duplicate,
    // 这里只拒绝路径或缺省标题的字符串形态，不探测目标文件是否可用。
    SP_ATTACHMENT_PATH_INVALID: "文件附件需要合法绝对路径和不超过 1000 字符的标题；文件名过长时请显式提供较短标题。没有写入任何东西，请修改后重试。",
    SP_ATTACHMENT_UNSUPPORTED: "当前接口或目标附件不支持安全更新，仅支持具唯一 ID 的 HTTP/HTTPS 链接和文件附件。",
    SP_ATTACHMENT_LIMIT: "完整附件元数据超过安全处理限额，请在 SP 中操作。",
    SP_NO_TASK: "找不到这个精确活动任务 ID，归档任务不能直接编辑附件。",
    SP_COMMAND_CANCELLED: "附件命令已取消或过期，没有继续写入。",
  };
  const error = new SpError(code, messages[code] || "SP 附件请求未完成，请先 list 确认当前状态，不要自动重试添加或移除。");
  if (cause?.outcomeUnknown === true) error.outcomeUnknown = true;
  return error;
}

export async function registerAttachmentTools(sdk, { bridge, guard, ok }) {
  await registerAppTool(sdk, {
    name: "sp_tasks_attachments",
    description: "需要 SP 配套扩展 0.5.0，文件附件需 0.8.0。list 查询一个精确活动任务的可编辑链接和文件附件，返回全附件 revision；链接行带 url，文件行只带 id 和 title（本地路径不返回）；otherCount 包含保留的图片、旧格式或无法安全编辑的附件。add/remove 必须先 list，把刚返回的 revision 作为 expectedRevision。add 用 kind 选类型：缺省 link，给 url（按标准 URL 规范化，相同 URL 拒绝重复）；kind:file 给 path（只接受非 UNC 的绝对路径形态，同一路径大小写不敏感去重，标题缺省取文件名）。文件附件仅存路径元数据：不解析、探测或读取目标，不保证存在、普通文件、大小或可读性；缺失、目录或大文件路径也可能保存，是否可用由用户主动在 SP 打开时确认。remove 按 attachmentId 精确移除链接或文件附件，目标已不存在且版本一致则不写。不上传、不下载、不读取文件内容、不打开文件或链接，也不删除文件。文件路径只在这台设备上有意义，Super Sync 到 Android 后会失效。SP 出于安全会拒绝用系统默认程序打开 .exe/.bat/.ps1/.lnk 等可执行后缀，这类文件能挂上但点击无反应，属于 SP 的边界。SHA-256 覆盖所有附件及隐藏字段；写前再次读取，写后核对整个数组。SP 没有原子比较写接口，applied-state 仅表示读回当前状态，不保证磁盘或跨设备同步完成。超时或结果未知先 list，不自动重试。单任务最多1000项、完整元数据256KiB。",
    parameters: {
      type: "object", additionalProperties: false, required: ["action", "taskId"],
      properties: {
        action: { type: "string", enum: ["list", "add", "remove"] },
        taskId: { type: "string", minLength: 1, maxLength: 240, description: "活动任务精确 ID，不接受名称或路径。" },
        expectedRevision: { type: "string", pattern: "^[a-f0-9]{64}$", description: "仅 add/remove 且必填：list 刚返回的完整附件 revision。" },
        kind: { type: "string", enum: ["link", "file"], description: "仅 add：缺省 link。file 需要 SP 扩展 0.8.0 或更新正式版。" },
        url: { type: "string", minLength: 1, maxLength: ATTACHMENT_URL_LIMIT, description: "仅 kind:link 的 add 且必填：HTTP/HTTPS 绝对 URL，不含空白、反斜杠或内嵌用户名密码。" },
        path: { type: "string", minLength: 1, maxLength: ATTACHMENT_PATH_LIMIT, description: "仅 kind:file 的 add 且必填：绝对路径，不接受相对路径、UNC、控制字符或尾部分隔符；只保存字符串，不探测存在性、类型、大小或可读性。" },
        title: { type: "string", maxLength: ATTACHMENT_TITLE_LIMIT, description: "仅 add：可选单行标题；文件附件缺省取文件名。" },
        attachmentId: { type: "string", minLength: 1, maxLength: 240, description: "仅 remove 且必填：list 返回的可编辑链接或文件附件精确 ID。" },
      },
    },
    execute: guard(async (args) => {
      if (!args || typeof args !== "object" || Array.isArray(args) || !["list", "add", "remove"].includes(args.action)) throw new SpError("SP_BAD_INPUT", "action 必须为 list、add 或 remove。");
      const { action, ...input } = args, op = `attachments.${action}`;
      let body;
      try { body = validateAttachmentCommand(op, input); }
      catch (error) { throw new SpError("SP_BAD_INPUT", error.message); }
      let status;
      try { status = await bridge.status(); }
      catch { throw new SpError("SP_BRIDGE_UNAVAILABLE", "无法确认 SP 扩展连接，请在任务台设置中刷新状态。"); }
      if (status?.enabled !== true || status.running !== true || status.connected !== true || status.available === false || status.accepting === false || status.stopping === true || status.error || status.protocol !== 1) throw new SpError("SP_BRIDGE_NOT_CONNECTED", "请先在任务台设置中连接 SP 配套扩展。");
      // 文件附件复用了旧协议里的 add，所以版本门必须按 kind 分开：
      // 0.5.0 的扩展会直接把带 path 的 add 当成非法参数拒绝，而不是降级成链接。
      const fileAdd = body.kind === "file";
      if (!versionAtLeast(status.pluginVersion, fileAdd ? "0.8.0" : "0.5.0")) throw new SpError("SP_BRIDGE_UPGRADE_REQUIRED", fileAdd ? "文件附件需要 SP 扩展 0.8.0 或更新正式版。" : "链接附件管理需要 SP 扩展 0.5.0 或更新正式版。");
      // 0.8.0 起插件支持 FILE 行，但只有宿主显式要才返回；旧宿主的契约会整份拒绝。
      if (versionAtLeast(status.pluginVersion, "0.8.0")) body.includeFiles = true;
      const writing = action !== "list";
      let result;
      try { result = await bridge.execute(op, body); }
      catch (cause) { throw attachmentCallError(cause, body.kind); }
      finally { if (writing) invalidateNotice(); }
      let snapshot;
      try { snapshot = projectAttachmentSnapshot(result); }
      catch { attachmentResponseError(writing); }
      if (snapshot.taskId !== body.taskId) attachmentResponseError(writing);
      if (writing) {
        if (!attachmentExactId(result.attachmentId) || typeof result.unchanged !== "boolean" || result.verification !== "applied-state") attachmentResponseError(true);
        if (action === "add") {
          const added = snapshot.attachments.find((row) => row.id === result.attachmentId);
          // 文件附件的行里没有 url（路径属于设备隐私），只能核对类型和标题。
          // 没给标题时由桥接运行时补文件名，所以这里只要求行确实是 FILE。
          // 链接行不给标题时插件也不会补 title，因此未指定标题就不核对 title，
          // 否则每次无标题添加都写成功却报「结果未知」。
          const titleMatches = !Object.hasOwn(body, "title") || added?.title === body.title;
          const matches = added && titleMatches && (fileAdd ? added.type === "FILE" : added.url === body.url);
          if (result.unchanged !== false || snapshot.revision === body.expectedRevision || !matches) attachmentResponseError(true);
        } else if (result.attachmentId !== body.attachmentId || snapshot.attachments.some((row) => row.id === body.attachmentId) || (result.unchanged ? snapshot.revision !== body.expectedRevision : snapshot.revision === body.expectedRevision)) attachmentResponseError(true);
      }
      return ok({ ...snapshot, ...(writing ? { attachmentId: result.attachmentId, unchanged: result.unchanged, verification: "applied-state" } : {}) });
    }),
  });
}
