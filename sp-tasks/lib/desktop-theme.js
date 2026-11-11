// desktop-theme.js — 让「SP 桌面卡片」跟着 Hana 当前主题换皮肤。
//
// 小窗只认一个通用外部主题文件：%APPDATA%\SP 桌面卡片\theme.json
//   { "theme": "<皮肤 id>", "source": "任务台" }
// 这里负责读 Hana 的 preferences.json、把主题映射成小窗的皮肤、原子写文件；
// 小窗那边不知道 Hana 的存在，换别的主题来源也能用同一个文件。
//
// 只在 Windows 上做事：小窗目前只有 Windows 版。

import path from "node:path";
import { homedir } from "node:os";
import { roamingRoots } from "./token.js";

const APP_DIR = "SP 桌面卡片";
const THEME_FILE = "theme.json";
const SETTING = "followDesktopTheme";
// 小窗 0.4.0 起把这 11 套 Hana 主题都做成了皮肤，名字和 Hana 的主题 id 一样，直接一比一映射。
const HANA_SKINS = new Set([
  "warm-paper",
  "midnight",
  "high-contrast",
  "grass-aroma",
  "contemplation",
  "absolutely",
  "delve",
  "deep-think",
  "new-warm-paper",
  "midnight-contrast",
  "coral",
]);
const SKIN_NAMES = {
  "warm-paper": "暖纸",
  midnight: "青夜",
  "high-contrast": "素白",
  "grass-aroma": "草香",
  contemplation: "沉思",
  absolutely: "Absolutely",
  delve: "随时准备接住你",
  "deep-think": "用户彻底怒了",
  "new-warm-paper": "新暖纸",
  "midnight-contrast": "青夜·高对比",
  coral: "珊瑚",
};

let started = false;
// POST 和后台 tick 共用写队列，避免旧写入在关闭清理之后又把覆盖文件放回来。
// GET 只观察文件，不排进写队列，慢读取不会拦住用户保存。
const followStates = new WeakMap();
function followState(sdk) {
  if (!followStates.has(sdk)) followStates.set(sdk, { work: Promise.resolve(), cleanup: null, reconcile: null });
  return followStates.get(sdk);
}
function queueThemeWrite(sdk, operation) {
  const state = followState(sdk);
  const result = state.work.then(operation);
  state.work = result.catch(() => {});
  return result;
}

function isMissing(error) {
  return error?.code === "ENOENT" ||
    ((!error?.code || error.code === "APP_HOST_ERROR") && /\bENOENT\b/.test(error?.message ?? ""));
}

/** Hana 用哪套，小窗就用同一套；auto 用 Hana 的亮色默认（暖纸）；认不出的退回新暖纸。 */
export function skinForTheme(id) {
  if (typeof id !== "string" || !id) return null;
  if (id === "auto") return "warm-paper";
  return HANA_SKINS.has(id) ? id : "new-warm-paper";
}

export const desktopSettingsPath = (root = roamingRoots()[0]) => (root ? path.join(root, APP_DIR, "settings.json") : "");

export const desktopThemePath = (root = roamingRoots()[0]) => (root ? path.join(root, APP_DIR, THEME_FILE) : "");

/** read 的返回值形状跨版本有过差异，把能读出字符串的几种都兜住。 */
function textOf(result) {
  if (typeof result === "string") return result;
  if (Buffer.isBuffer(result)) return result.toString("utf8");
  if (result && typeof result === "object") {
    for (const key of ["content", "text", "data", "body"]) {
      if (typeof result[key] === "string") return result[key];
      if (Buffer.isBuffer(result[key])) return result[key].toString("utf8");
    }
  }
  if (result && typeof result.length === "number") {
    try {
      return Buffer.from(result).toString("utf8");
    } catch {
      return "";
    }
  }
  return "";
}

async function exists(sdk, file) {
  try {
    await sdk.resources.stat({ kind: "local-file", path: file });
    return true;
  } catch {
    return false;
  }
}

async function readText(sdk, file) {
  return textOf(await sdk.resources.read({ kind: "local-file", path: file }));
}

/** Hana 当前主题；读不到时返回 { theme: null, error }。home 可注入，测试用。 */
export async function readHanaTheme(sdk, { home } = {}) {
  const base = home || (() => {
    try {
      return homedir();
    } catch {
      return "";
    }
  })();
  if (!base) return { theme: null, error: "拿不到用户主目录" };
  const file = path.join(base, ".hanako", "user", "preferences.json");
  try {
    const prefs = JSON.parse(await readText(sdk, file));
    const theme = prefs?.appearance?.theme;
    if (typeof theme === "string" && theme) return { theme, error: null };
    return { theme: null, error: "Hana 设置里没有主题字段" };
  } catch (error) {
    return { theme: null, error: `读不到 Hana 当前主题：${error?.message ?? error}` };
  }
}

/**
 * 小窗那边现在是什么状态：
 * found 有没有装、follow 开关、hanaTheme Hana 当前主题、skin 映射后的皮肤、active 是否真的在跟随。
 */
export async function status(sdk, follow, opts = {}) {
  const file = desktopThemePath(opts.root);
  if (!file) return { found: false, follow: !!follow, hanaTheme: null, skin: null, active: false, file: "", error: "拿不到用户目录" };
  const found = await exists(sdk, desktopSettingsPath(opts.root));
  const hana = await readHanaTheme(sdk, opts);
  const skin = hana.theme ? skinForTheme(hana.theme) : null;
  let active = false;
  let error = hana.error ?? null;
  if (follow && found && skin) {
    try {
      const override = JSON.parse(await readText(sdk, file));
      active = override?.theme === skin;
      if (!active) error = "小窗的主题文件与 Hana 当前主题不一致，尚未跟随";
    } catch (cause) {
      error = `读不到小窗的主题文件：${cause?.message ?? cause}`;
    }
  }
  // active 只表示动态跟随；关掉后若清理失败，仍要把真实失败留给设置页。
  if (!follow && followState(sdk).cleanup?.error) error = followState(sdk).cleanup.error;
  if (followState(sdk).reconcile) error = followState(sdk).reconcile.error;
  return {
    found,
    follow: !!follow,
    hanaTheme: hana.theme,
    skin,
    skinName: skin ? SKIN_NAMES[skin] ?? skin : null,
    active,
    file,
    error,
  };
}

/** 原子写：先写 .tmp 再改名，小窗不会读到写了一半的 JSON。 */
async function writeTheme(sdk, skin, root) {
  const file = desktopThemePath(root);
  const tmp = `${file}.tmp`;
  const body = JSON.stringify({ theme: skin, source: "任务台" });
  try {
    await sdk.resources.write({ kind: "local-file", path: tmp }, body);
    await sdk.resources.rename({ kind: "local-file", path: tmp }, { kind: "local-file", path: file });
  } catch {
    await sdk.resources.write({ kind: "local-file", path: file }, body);
    try {
      await sdk.resources.delete({ kind: "local-file", path: tmp });
    } catch {
      // 临时文件删不掉不影响结果
    }
  }
}

async function removeTheme(sdk, root) {
  const file = desktopThemePath(root);
  if (!file) throw new Error("拿不到用户目录");
  // 只有明确不存在才能跳过删除，权限拒绝不能当作「已经删掉」。
  // 文件本来就不在时不要调 delete：Hana 的安装校验会把 lstat 的 ENOENT 当成安装失败。
  try {
    await sdk.resources.stat({ kind: "local-file", path: file });
  } catch (error) {
    if (isMissing(error)) return;
    throw error;
  }
  try {
    await sdk.resources.delete({ kind: "local-file", path: file });
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
}

async function retryCleanup(sdk) {
  const state = followState(sdk);
  if (!state.cleanup) return null;
  try {
    await removeTheme(sdk, state.cleanup.opts.root);
    state.cleanup = null;
    return null;
  } catch (error) {
    state.cleanup.error = `删不了小窗的主题文件，覆盖可能仍生效，将重试清理：${error?.message ?? error}`;
    return state.cleanup.error;
  }
}

/** 只在写队列内部调用，避免保存配置后再次入队而等待自己。 */
async function syncNow(sdk, follow, opts) {
  const state = followState(sdk);
  if (follow) state.cleanup = null;
  const st = await status(sdk, follow, opts);
  if (!follow) {
    state.cleanup = { opts, error: null };
    const error = await retryCleanup(sdk);
    return { ...st, active: false, error };
  }
  if (!st.found) return { ...st, active: false };
  if (!st.skin) return { ...st, active: false, error: st.error || "认不出 Hana 的主题" };
  try {
    await writeTheme(sdk, st.skin, opts.root);
    return { ...st, active: true, error: null };
  } catch (error) {
    return { ...st, active: false, error: `写不了小窗的主题文件：${error?.message ?? error}` };
  }
}

/** 保存确认丢失时，只依据重新读到的布尔值协调；未知状态留给后续 tick 重试。 */
async function reconcileFollow(sdk, readConfig = () => sdk.config.getAll()) {
  const state = followState(sdk), pending = state.reconcile;
  try {
    const all = await readConfig();
    if (typeof all?.[SETTING] !== "boolean") throw new Error("读不到有效的主题跟随开关");
    const result = await syncNow(sdk, all[SETTING], pending.opts);
    state.reconcile = null;
    return result;
  } catch (error) {
    pending.error = `主题跟随设置保存未确认，实际状态尚无法协调，将重试：${error?.message ?? error}`;
    throw error;
  }
}

/** 立即同步一次；关掉跟随会删掉外部主题文件，失败交给后台继续重试。 */
export function sync(sdk, follow, opts = {}) {
  return queueThemeWrite(sdk, () => syncNow(sdk, follow, opts));
}

/** 配置和覆盖文件共用一个队列槽，多个设置页与后台 tick 都不能插入半次保存。 */
export function setFollow(sdk, follow, opts = {}) {
  return queueThemeWrite(sdk, async () => {
    const state = followState(sdk);
    try { await sdk.config.set(SETTING, follow); }
    catch (error) {
      state.reconcile = { opts, error: "主题跟随设置保存未确认，正在重新检查实际开关。" };
      try { await reconcileFollow(sdk); }
      catch { /* 协调失败已留在状态中；保留原保存异常，后台仍会重试。 */ }
      throw error;
    }
    state.reconcile = null;
    return syncNow(sdk, follow, opts);
  });
}

/**
 * 插件加载后每 5 秒看一眼：开关变了就同步，Hana 换主题了就重写。
 * 文件被删掉也会补回来。只在 Windows 上跑；timer 不拖住进程退出。
 */
export function startDesktopFollow(sdk) {
  if (started || process.platform !== "win32") return;
  started = true;
  // 装好后默认就是没跟随：首次加载不要主动删 theme.json，否则安装确认阶段会被 ENOENT 打断。
  let lastFollow = false;
  let lastSkin = null;
  let busy = false;

  const tick = async () => {
    if (busy) return;
    busy = true;
    try {
      await queueThemeWrite(sdk, async () => {
        const all = await sdk.config.getAll();
        const state = followState(sdk);
        if (state.reconcile) {
          const st = await reconcileFollow(sdk, () => all);
          lastFollow = st.follow;
          lastSkin = st.active ? st.skin : null;
          if (st.error) throw new Error(st.error);
          return;
        }
        const follow = all?.[SETTING] === true;
        if (!follow) {
          if (lastFollow && !state.cleanup) state.cleanup = { opts: {}, error: null };
          lastFollow = false;
          lastSkin = null;
          const error = await retryCleanup(sdk);
          if (error) throw new Error(error);
          return;
        }
        state.cleanup = null;
        lastFollow = true;
        const st = await status(sdk, true);
        if (!st.found) {
          lastSkin = null;
          return;
        }
        if (!st.skin) return; // 读不到 Hana 主题就保留上一次写好的文件
        if (st.skin !== lastSkin || !st.active) {
          await writeTheme(sdk, st.skin);
          lastSkin = st.skin;
        }
      });
    } catch (error) {
      try {
        await sdk.logger.warn(`sp-tasks: desktop theme follow failed: ${error?.message ?? error}`);
      } catch {
        // 日志也失败就算了，不影响任务功能
      }
    } finally {
      busy = false;
    }
  };

  const timer = setInterval(tick, 5000);
  if (typeof timer.unref === "function") timer.unref();
  // 等安装确认 / 启动流程走完再碰外部文件，别在 apply() 期间做资源操作。
  const first = setTimeout(() => void tick(), 2000);
  if (typeof first.unref === "function") first.unref();
}
