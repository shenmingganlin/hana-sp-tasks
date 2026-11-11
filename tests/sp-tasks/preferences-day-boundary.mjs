import assert from "node:assert/strict";
import test from "node:test";
import { parseDayStartTime, applyDayBoundary, refreshDayBoundary } from "../../sp-tasks/lib/day-boundary.js";
import { getDayStartMinutes, localDay, dayRange, setDayStartMinutes } from "../../sp-tasks/lib/date.js";
import { taskIsPlannedForDay, taskIsOverdue } from "../../sp-tasks/lib/view.js";

test("day boundary parses HH:MM and drives localDay/dayRange", () => {
  assert.equal(parseDayStartTime("04:00"), 240);
  assert.equal(parseDayStartTime("4:30"), 270);
  assert.equal(parseDayStartTime("24:00"), null);
  assert.equal(parseDayStartTime("4:60"), null);
  assert.equal(parseDayStartTime("x"), null);
  setDayStartMinutes(240);
  assert.equal(localDay(new Date(2026, 10, 7, 2, 0)), "2026-11-06");
  assert.equal(localDay(new Date(2026, 10, 7, 4, 0)), "2026-11-07");
  assert.deepEqual(dayRange("2026-11-06"), [new Date(2026, 10, 6, 4, 0).getTime(), new Date(2026, 10, 7, 4, 0).getTime()]);
  setDayStartMinutes(0);
  assert.equal(localDay(new Date(2026, 10, 7, 2, 0)), "2026-11-07");
  assert.equal(getDayStartMinutes(), 0);
  applyDayBoundary(540);
  assert.equal(getDayStartMinutes(), 540);
  applyDayBoundary(0);
});

test("day boundary handles every minute and both sides of each edge", () => {
  for (const minutes of [0, 240, 270, 540]) {
    setDayStartMinutes(minutes);
    const day = "2026-11-06";
    const [start, end] = dayRange(day);
    assert.equal(localDay(new Date(start - 1)), "2026-11-05", `${minutes} start-1`);
    assert.equal(localDay(new Date(start)), day, `${minutes} start`);
    assert.equal(localDay(new Date(end - 1)), day, `${minutes} end-1`);
    assert.equal(localDay(new Date(end)), "2026-11-07", `${minutes} end`);
  }
  setDayStartMinutes(0);
});

test("refreshDayBoundary caches, dedupes pending and keeps the last value on failure", async () => {
  let calls = 0;
  const bridge = { execute: async () => { calls += 1; return { settings: { startOfNextDayTime: "04:30" } }; } };
  applyDayBoundary(0, 0);
  assert.equal(await refreshDayBoundary(bridge, 60_001), 270);
  assert.equal(await refreshDayBoundary(bridge, 60_500), 270);
  assert.equal(calls, 1);
  assert.equal(await refreshDayBoundary({ execute: async () => { throw new Error("offline"); } }, 120_002), 270);
  assert.equal(getDayStartMinutes(), 270);
  applyDayBoundary(0, 0);
});

test("concurrent refreshes share one bridge call", async () => {
  let calls = 0;
  let release;
  const slow = { execute: () => { calls += 1; return new Promise((resolve) => { release = resolve; }); } };
  applyDayBoundary(0, 0);
  const a = refreshDayBoundary(slow, 180_000);
  const b = refreshDayBoundary(slow, 180_000);
  await Promise.resolve();
  release({ settings: { startOfNextDayTime: "09:00" } });
  assert.deepEqual(await Promise.all([a, b]), [540, 540]);
  assert.equal(calls, 1);
  applyDayBoundary(0, 0);
});

test("view helpers use the configured 09:00 boundary", () => {
  setDayStartMinutes(540);
  const task = { dueDay: "2026-11-06", dueWithTime: new Date(2026, 10, 6, 9, 0).getTime(), isDone: false };
  assert.equal(taskIsPlannedForDay(task, "2026-11-06"), true);
  assert.equal(taskIsOverdue(task, "2026-11-07", new Date(2026, 10, 7, 8, 59).getTime()), true);
  setDayStartMinutes(0);
});
