/** Status-only REST check: never fetches task data, mutates SP or returns credentials. */
export async function checkRestConnection(sdk, cfg) {
  if (!cfg?.accessToken) return { state: "offline", code: "SP_NO_TOKEN" };
  try {
    const response = await sdk.network.fetch(cfg.baseUrl + "/health", {
      method: "GET", headers: { Authorization: `Bearer ${cfg.accessToken}`, Accept: "application/json" }, timeoutMs: 3000,
    });
    const payload = await response.json();
    if (response.status === 401) return { state: "offline", code: "SP_UNAUTHORIZED" };
    if (payload?.error?.code === "API_DISABLED") return { state: "offline", code: "SP_API_DISABLED" };
    if (!response.ok || payload?.ok !== true || payload?.data?.server !== "up" || typeof payload?.data?.rendererReady !== "boolean") {
      return { state: "unknown", code: "SP_BAD_RESPONSE" };
    }
    return payload.data.rendererReady ? { state: "ready" } : { state: "offline", code: "SP_NOT_READY" };
  } catch { return { state: "unknown", code: "SP_CONNECTION_UNAVAILABLE" }; }
}
