import assert from "node:assert/strict";
import test from "node:test";
import { projectPairing } from "../../sp-tasks/lib/pairing-state.js";

const base = { configured: true, enabled: true, connected: true, protocol: 1, pluginVersion: "0.8.0" };
test("expired or future authentication cannot count as connected", () => {
  assert.equal(projectPairing({ ...base, lastSeen: 1000 }, { now: 32000, leaseMs: 30000 }).state, "stale");
  assert.equal(projectPairing({ ...base, lastSeen: 33000 }, { now: 32000, leaseMs: 30000 }).connected, false);
  assert.equal(projectPairing({ ...base, lastSeen: 31000 }, { now: 32000, leaseMs: 30000 }).state, "connected");
});
test("disabling retains historical evidence but blocks connection", () => {
  const result = projectPairing({ ...base, enabled: false, lastSeen: 31000 }, { now: 32000 });
  assert.equal(result.state, "disabled"); assert.equal(result.connected, false);
  assert.equal(result.pluginVersion, "0.8.0");
});
test("credentials alone prove neither plugin installation nor authentication", () => {
  assert.equal(projectPairing({ ...base, connected: false, lastSeen: null }).state, "waiting");
  assert.equal(projectPairing({ ...base, configured: false, lastSeen: 31000 }).state, "unpaired");
});
