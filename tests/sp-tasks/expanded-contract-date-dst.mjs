import assert from "node:assert/strict";
import test from "node:test";
import { spawnSync } from "node:child_process";

const dateUrl = new URL("../../sp-tasks/lib/date.js", import.meta.url).href;
const viewUrl = new URL("../../sp-tasks/lib/view.js", import.meta.url).href;
const cases = [
  {
    name: "fall 01:30 boundary includes the second 01:15 and 01:30",
    minutes: 90,
    days: ["2026-10-31", "2026-11-01", "2026-11-02"],
    ranges: [
      ["2026-10-31", "2026-10-31T05:30:00.000Z", "2026-11-01T05:30:00.000Z", 24],
      ["2026-11-01", "2026-11-01T05:30:00.000Z", "2026-11-02T06:30:00.000Z", 25],
      ["2026-11-02", "2026-11-02T06:30:00.000Z", "2026-11-03T06:30:00.000Z", 24],
    ],
    instants: [
      ["2026-11-01T01:15:00-04:00", "2026-10-31", 240],
      ["2026-11-01T01:29:59.999-04:00", "2026-10-31", 240],
      ["2026-11-01T01:30:00-04:00", "2026-11-01", 240],
      ["2026-11-01T01:15:00-05:00", "2026-11-01", 300],
      ["2026-11-01T01:30:00-05:00", "2026-11-01", 300],
      ["2026-11-02T01:29:59.999-05:00", "2026-11-01", 300],
      ["2026-11-02T01:30:00-05:00", "2026-11-02", 300],
    ],
  },
  {
    name: "fall 01:15 boundary does not restart during the repeated hour",
    minutes: 75,
    days: ["2026-10-31", "2026-11-01", "2026-11-02"],
    ranges: [
      ["2026-10-31", "2026-10-31T05:15:00.000Z", "2026-11-01T05:15:00.000Z", 24],
      ["2026-11-01", "2026-11-01T05:15:00.000Z", "2026-11-02T06:15:00.000Z", 25],
      ["2026-11-02", "2026-11-02T06:15:00.000Z", "2026-11-03T06:15:00.000Z", 24],
    ],
    instants: [
      ["2026-11-01T01:14:59.999-04:00", "2026-10-31", 240],
      ["2026-11-01T01:15:00-04:00", "2026-11-01", 240],
      ["2026-11-01T01:14:59.999-05:00", "2026-11-01", 300],
      ["2026-11-01T01:15:00-05:00", "2026-11-01", 300],
    ],
  },
  {
    name: "spring missing 02:30 boundary places 03:10 in the preceding range",
    minutes: 150,
    days: ["2026-03-07", "2026-03-08", "2026-03-09"],
    ranges: [
      ["2026-03-07", "2026-03-07T07:30:00.000Z", "2026-03-08T07:30:00.000Z", 24],
      ["2026-03-08", "2026-03-08T07:30:00.000Z", "2026-03-09T06:30:00.000Z", 23],
      ["2026-03-09", "2026-03-09T06:30:00.000Z", "2026-03-10T06:30:00.000Z", 24],
    ],
    instants: [
      ["2026-03-08T01:59:59.999-05:00", "2026-03-07", 300],
      ["2026-03-08T03:10:00-04:00", "2026-03-07", 240],
      ["2026-03-08T03:29:59.999-04:00", "2026-03-07", 240],
      ["2026-03-08T03:30:00-04:00", "2026-03-08", 240],
      ["2026-03-09T02:29:59.999-04:00", "2026-03-08", 240],
      ["2026-03-09T02:30:00-04:00", "2026-03-09", 240],
    ],
  },
  {
    name: "spring existing 03:10 boundary and adjacent days remain contiguous",
    minutes: 190,
    days: ["2026-03-07", "2026-03-08", "2026-03-09"],
    ranges: [
      ["2026-03-07", "2026-03-07T08:10:00.000Z", "2026-03-08T07:10:00.000Z", 23],
      ["2026-03-08", "2026-03-08T07:10:00.000Z", "2026-03-09T07:10:00.000Z", 24],
      ["2026-03-09", "2026-03-09T07:10:00.000Z", "2026-03-10T07:10:00.000Z", 24],
    ],
    instants: [
      ["2026-03-08T03:09:59.999-04:00", "2026-03-07", 240],
      ["2026-03-08T03:10:00-04:00", "2026-03-08", 240],
      ["2026-03-09T03:09:59.999-04:00", "2026-03-08", 240],
      ["2026-03-09T03:10:00-04:00", "2026-03-09", 240],
    ],
  },
];

for (const fixture of cases) {
  // Subtracting wall-clock minutes instead of comparing resolved range endpoints breaks this contract.
  test(`T06 ${fixture.name}`, () => {
    const code = `
      import assert from 'node:assert/strict';
      import { localDay, dayRange, shiftDay, setDayStartMinutes } from ${JSON.stringify(dateUrl)};
      import { taskIsPlannedForDay } from ${JSON.stringify(viewUrl)};
      const f = ${JSON.stringify(fixture)};
      assert.equal(new Date('2026-01-01T12:00:00Z').getTimezoneOffset(), 300);
      assert.equal(new Date('2026-07-01T12:00:00Z').getTimezoneOffset(), 240);
      setDayStartMinutes(f.minutes);
      for (const [iso, day, offset] of f.instants) {
        const at = new Date(iso);
        assert.equal(at.getTimezoneOffset(), offset, iso + ' timezone must really be New York');
        assert.equal(localDay(at), day, iso + ' literal logical day');
        const [start, end] = dayRange(day);
        assert.ok(+at >= start && +at < end, iso + ' must belong to its returned localDay range');
        for (const candidate of f.days) assert.equal(taskIsPlannedForDay({dueWithTime: +at}, candidate), candidate === day, iso + ' planned view ' + candidate);
      }
      for (const [day, startIso, endIso, hours] of f.ranges) {
        const [start, end] = dayRange(day);
        assert.equal(new Date(start).toISOString(), startIso);
        assert.equal(new Date(end).toISOString(), endIso);
        assert.equal((end - start) / 3600000, hours, 'Logical days need not last 24h');
        const previous = shiftDay(day, -1), next = shiftDay(day, 1);
        assert.equal(localDay(new Date(start - 1)), previous, day + ' start-1');
        assert.equal(localDay(new Date(start)), day, day + ' start');
        assert.equal(localDay(new Date(end - 1)), day, day + ' end-1');
        assert.equal(localDay(new Date(end)), next, day + ' end');
        assert.equal(dayRange(previous)[1], start);
        assert.equal(dayRange(next)[0], end);
      }
    `;
    const result = spawnSync(process.execPath, ["--input-type=module", "-"], {
      input: code,
      env: { ...process.env, TZ: "America/New_York" },
      encoding: "utf8",
      timeout: 15_000,
    });
    assert.equal(result.status, 0, `${result.error || ""}\n${result.stdout}\n${result.stderr}`);
  });
}
