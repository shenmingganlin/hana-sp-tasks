/** A generated code is not evidence that SP installed or saved the plugin. */
export function projectPairing(bridge, { now = Date.now(), leaseMs = 30000 } = {}) {
  if (!bridge?.configured) return { state: "unpaired", connected: false, lastSeen: null, pluginVersion: null };
  const lastSeen = Number.isSafeInteger(bridge.lastSeen) && bridge.lastSeen >= 0 ? bridge.lastSeen : null;
  const pluginVersion = typeof bridge.pluginVersion === "string" ? bridge.pluginVersion : null;
  if (!bridge.enabled) return { state: "disabled", connected: false, lastSeen, pluginVersion };
  const fresh = bridge.connected === true && bridge.protocol === 1 && lastSeen !== null &&
    now >= lastSeen && now - lastSeen < leaseMs;
  return { state: fresh ? "connected" : lastSeen !== null ? "stale" : "waiting",
    connected: fresh, lastSeen, pluginVersion };
}
