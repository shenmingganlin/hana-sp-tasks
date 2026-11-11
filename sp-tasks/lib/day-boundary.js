// lib/day-boundary.js — 从 SP 读「一天从几点起算」，并接到 date.js
//
// SP 自己把 misc.startOfNextDayTime（"04:00" 这种）当一天的界；任务台必须用同一个界，
// 否则凌晨那几条任务这边算「今天」、那边算「昨天」。
//
// 读失败只保留上一次的值：日界线错一分钟的代价，远小于因为它读不到就让整轮对话报错。
// 缓存 60 秒，避免每次工具调用都去问一遍 SP。

import { getDayStartMinutes, setDayStartMinutes } from "./date.js";

const TTL_MS = 60_000;

let cachedAt = 0;
let pending = null;
let revision = 0;

/** "04:30" → 270；"24:00" / "4:60" / 非字符串 → null（不猜）。 */
export function parseDayStartTime(value) {
  if (typeof value !== "string") return null;
  const match = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(value);
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** 立即应用一个界（来自刚写入成功的 misc 或启动时的读取）。非法值返回 false。 */
export function applyDayBoundary(minutes, now = Date.now()) {
  if (!Number.isInteger(minutes) || minutes < 0 || minutes > 1439) return false;
  setDayStartMinutes(minutes);
  cachedAt = now;
  revision++;
  return true;
}

/**
 * 缓存期内直接返回；过期时问一次 SP。
 * 并发调用共享同一个请求，失败保留上一次的值。
 */
export async function refreshDayBoundary(bridge, now = Date.now()) {
  if (now - cachedAt < TTL_MS) return getDayStartMinutes();
  if (pending) return pending;
  const startedRevision = revision;
  pending = (async () => {
    try {
      const result = await bridge.execute("preferences.list", { section: "misc" });
      const minutes = parseDayStartTime(result?.settings?.startOfNextDayTime);
      if (minutes === null) throw new Error("SP returned an invalid day start time");
      // 请求发出后的成功保存优先；旧快照不能覆盖新的日界及缓存时间。
      if (revision === startedRevision) applyDayBoundary(minutes, now);
    } catch {
      // 读不到就沿用上一次的界；这是显示口径，不该让对话失败。
    } finally {
      pending = null;
    }
    return getDayStartMinutes();
  })();
  return pending;
}
