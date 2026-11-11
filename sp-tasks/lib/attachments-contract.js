// Shared by Hana and the SP plugin. URLs are attachment metadata, never fetched.
export const ATTACHMENT_OPS = Object.freeze(["attachments.list", "attachments.add", "attachments.remove"]);
export const ATTACHMENT_URL_LIMIT = 4096;
export const ATTACHMENT_PATH_LIMIT = 4096;
export const ATTACHMENT_TITLE_LIMIT = 1000;
export const ATTACHMENT_COUNT_LIMIT = 1000;
export const ATTACHMENT_BYTES_LIMIT = 256 * 1024;

const attachmentRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
export const attachmentExactId = (value) => typeof value === "string" && value.length > 0 && value.length <= 240 && value === value.trim() && !/[\u0000-\u001f\u007f\\/]/.test(value) && ![".", ".."].includes(value);
export const attachmentRevisionValid = (value) => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
function attachmentError(code, message) { throw Object.assign(new Error(message), { code }); }

export function normalizeAttachmentUrl(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > ATTACHMENT_URL_LIMIT || value !== value.trim() || /[\u0000-\u0020\u007f\\]/.test(value) || !/^https?:\/\//i.test(value)) attachmentError("SP_BAD_INPUT", "url must be an absolute HTTP or HTTPS URL without whitespace or backslashes.");
  let url;
  try { url = new URL(value); }
  catch { attachmentError("SP_BAD_INPUT", "url must be a valid absolute HTTP or HTTPS URL."); }
  if (!["http:", "https:"].includes(url.protocol) || !url.hostname || url.username || url.password || url.href.length > ATTACHMENT_URL_LIMIT) attachmentError("SP_BAD_INPUT", "url must use HTTP or HTTPS and must not contain embedded credentials.");
  return url.href;
}

/**
 * 文件附件的路径只校验形态；桥接和插件都不解析或探测文件系统目标。
 * 即使绝对路径没有 UNC 前缀，也可能经重解析点或映射盘访问网络。
 * 这里只存元数据，存在性、文件类型、大小和可读性不作保证。
 * 这里拒绝相对路径、UNC 和控制字符，避免把一个含糊的字符串写进 SP。
 */
const attachmentUncLike = (value) => {
  const trimmed = value.trim();
  return trimmed.length >= 2 && (trimmed[0] === "/" || trimmed[0] === "\\") && (trimmed[1] === "/" || trimmed[1] === "\\");
};
export function normalizeAttachmentFilePath(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > ATTACHMENT_PATH_LIMIT ||
      value !== value.trim() || /[\u0000-\u001f\u007f]/.test(value) ||
      // UNC 必须两种斜杠都挡：`//host/share` 在 Windows 上同样是网络路径。
      // 只挡 `\\` 会留下网络路径元数据——SP 自己的
      // isPathSafeToOpen 也是把 "/" 和 "\\" 一起算作 UNC 的。
      attachmentUncLike(value) ||
      // 尾部分隔符会让插件的 basename 变成空串（`C:\a\b.pdf\` 拆开最后一节是 ""），
      // 于是补不出标题、附件显示空白，所以必须在形态层挡掉。
      /[\\/]$/.test(value) ||
      !(/^[A-Za-z]:[\\/]/.test(value) || value.startsWith("/"))) {
    attachmentError("SP_BAD_INPUT", "path must be an absolute file path without a UNC prefix, trailing separator or control characters.");
  }
  return value;
}

export function validateAttachmentCommand(op, args) {
  if (!ATTACHMENT_OPS.includes(op) || !attachmentRecord(args)) attachmentError("SP_BAD_INPUT", "Unsupported attachment operation or arguments.");
  // includeFiles 是宿主声明「我认识 FILE 行」的开关。0.8.0 扩展可能先于 0.13.0
  // 任务台装到机器上，而旧宿主把 FILE 行当成整份快照无效；没有这个开关时插件只能
  // 回链接视图，否则装了新扩展反而让链接附件一起失效。
  const allowed = op === "attachments.list" ? ["taskId", "includeFiles"]
    : op === "attachments.add" ? ["taskId", "kind", "url", "path", "title", "expectedRevision", "includeFiles"]
    : ["taskId", "attachmentId", "expectedRevision", "includeFiles"];
  const unknown = Object.keys(args).filter((key) => !allowed.includes(key));
  if (unknown.length) attachmentError("SP_BAD_INPUT", `Unexpected attachment argument: ${unknown.join(", ")}.`);
  if (!Object.hasOwn(args, "taskId") || !attachmentExactId(args.taskId)) attachmentError("SP_BAD_INPUT", "taskId must be an exact active task ID, not a path.");
  if (Object.hasOwn(args, "includeFiles") && typeof args.includeFiles !== "boolean") attachmentError("SP_BAD_INPUT", "includeFiles must be a boolean.");
  const includeFiles = args.includeFiles === true;
  if (op === "attachments.list") return { taskId: args.taskId, ...(includeFiles ? { includeFiles } : {}) };
  if (!Object.hasOwn(args, "expectedRevision") || !attachmentRevisionValid(args.expectedRevision)) attachmentError("SP_BAD_INPUT", "expectedRevision must be the complete revision just returned by list.");
  if (op === "attachments.remove") {
    if (!Object.hasOwn(args, "attachmentId") || !attachmentExactId(args.attachmentId)) attachmentError("SP_BAD_INPUT", "attachmentId must be an exact link or file attachment ID.");
    return { taskId: args.taskId, attachmentId: args.attachmentId, expectedRevision: args.expectedRevision, ...(includeFiles ? { includeFiles } : {}) };
  }
  // kind 缺省仍是 link：0.5.0 起的调用方只传 url，不能因为新增文件附件而失效。
  const kind = Object.hasOwn(args, "kind") ? args.kind : "link";
  if (kind !== "link" && kind !== "file") attachmentError("SP_BAD_INPUT", "kind must be link or file.");
  if (Object.hasOwn(args, "title") && (typeof args.title !== "string" || args.title.length > ATTACHMENT_TITLE_LIMIT || /[\u0000-\u001f\u007f]/.test(args.title))) attachmentError("SP_BAD_INPUT", "title must be a single-line string of at most 1000 characters.");
  const title = Object.hasOwn(args, "title") ? { title: args.title } : {};
  // 只有文件附件才把 kind 放到线上。0.5.0–0.7.0 的插件把 add 的参数集合写死成
  // taskId/url/title/expectedRevision，多一个 kind 就会整条拒绝；缺省 link 必须
  // 保持旧形状，否则没升级扩展的用户连链接附件都用不了。
  if (kind === "link") {
    if (Object.hasOwn(args, "path")) attachmentError("SP_BAD_INPUT", "A link attachment takes url, not path.");
    return { taskId: args.taskId, url: normalizeAttachmentUrl(args.url), ...title, expectedRevision: args.expectedRevision, ...(includeFiles ? { includeFiles } : {}) };
  }
  if (Object.hasOwn(args, "url")) attachmentError("SP_BAD_INPUT", "A file attachment takes path, not url.");
  // 文件附件必然要求 includeFiles：0.7.0 及更早的插件不认识 kind，这里带上也无害，
  // 但宿主只在扩展 >= 0.8.0 时才会发这条命令。
  return { taskId: args.taskId, kind: "file", path: normalizeAttachmentFilePath(args.path), ...title, expectedRevision: args.expectedRevision, includeFiles: true };
}

export function projectAttachmentSnapshot(value) {
  if (!attachmentRecord(value) || !attachmentExactId(value.taskId) || !attachmentRevisionValid(value.revision) || !Array.isArray(value.attachments) || !Number.isSafeInteger(value.totalCount) || value.totalCount < 0 || value.totalCount > ATTACHMENT_COUNT_LIMIT || !Number.isSafeInteger(value.otherCount) || value.otherCount < 0 || value.otherCount + value.attachments.length !== value.totalCount) attachmentError("SP_ATTACHMENT_BAD_STATE", "SP did not return a complete attachment snapshot.");
  const seen = new Set();
  const attachments = value.attachments.map((row) => {
    if (!attachmentRecord(row) || !attachmentExactId(row.id) || seen.has(row.id) ||
        (row.type !== "LINK" && row.type !== "FILE") ||
        Object.hasOwn(row, "title") && (typeof row.title !== "string" || row.title.length > ATTACHMENT_TITLE_LIMIT || /[\u0000-\u001f\u007f]/.test(row.title))) attachmentError("SP_ATTACHMENT_BAD_STATE", "SP did not return valid, unambiguous link or file attachments.");
    seen.add(row.id);
    const title = Object.hasOwn(row, "title") ? { title: row.title } : {};
    // 文件行只暴露 id 和标题：本地路径是设备隐私，0.5.0 起就明确不外泄。
    // 删除按 id 精确匹配，不需要把路径回传给模型。
    if (row.type === "FILE") return { id: row.id, type: "FILE", ...title };
    let url;
    try { url = normalizeAttachmentUrl(row.url); }
    catch { attachmentError("SP_ATTACHMENT_BAD_STATE", "SP returned an unsupported attachment URL."); }
    if (url !== row.url) attachmentError("SP_ATTACHMENT_BAD_STATE", "SP did not return a normalized attachment URL.");
    return { id: row.id, type: "LINK", url, ...title };
  });
  return { taskId: value.taskId, attachments, revision: value.revision, totalCount: value.totalCount, otherCount: value.otherCount };
}
