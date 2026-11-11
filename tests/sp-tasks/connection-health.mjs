import assert from "node:assert/strict";
import test from "node:test";
import { checkRestConnection } from "../../sp-tasks/lib/connection-health.js";
const response = (status, data) => new Response(JSON.stringify(data), { status });

test("guide health checks only the REST health endpoint and returns no private data", async () => {
  assert.equal(typeof checkRestConnection, "function");
  const calls = [];
  const sdk = { network: { fetch: async (url, init) => {
    calls.push({ url, method: init.method });
    return response(200, { ok: true, data: { server: "up", rendererReady: true, privateSentinel: "do-not-return" } });
  } } };
  const result = await checkRestConnection(sdk, { baseUrl: "http://127.0.0.1:3876", accessToken: "synthetic-secret" });
  assert.deepEqual(result, { state: "ready" });
  assert.deepEqual(calls, [{ url: "http://127.0.0.1:3876/health", method: "GET" }]);
  assert.doesNotMatch(JSON.stringify(result), /secret|do-not-return/);
});

test("missing credentials and malformed or rejected health never claim readiness", async () => {
  assert.equal(typeof checkRestConnection, "function");
  const missing = await checkRestConnection({ network: { fetch: () => assert.fail("No token must not request") } }, { accessToken: "" });
  assert.equal(missing.state, "offline");
  for (const [status, payload, expected] of [
    [401, { ok: false, error: { message: "private-sentinel" } }, "SP_UNAUTHORIZED"],
    [503, { ok: false, error: { code: "API_DISABLED" } }, "SP_API_DISABLED"],
    [200, { ok: true, data: { server: "up", rendererReady: false } }, "SP_NOT_READY"],
    [200, { ok: true, data: [] }, "SP_BAD_RESPONSE"],
  ]) {
    const result = await checkRestConnection({ network: { fetch: async () => response(status, payload) } }, { baseUrl: "http://127.0.0.1:3876", accessToken: "synthetic" });
    assert.notEqual(result.state, "ready");
    assert.equal(result.code, expected);
    assert.doesNotMatch(JSON.stringify(result), /private-sentinel/);
  }
});

test("network exceptions have a fixed safe projection", async () => {
  assert.equal(typeof checkRestConnection, "function");
  const result = await checkRestConnection({ network: { fetch: async () => { throw new Error("private-path-token"); } } }, { baseUrl: "http://127.0.0.1:3876", accessToken: "synthetic" });
  assert.deepEqual(result, { state: "unknown", code: "SP_CONNECTION_UNAVAILABLE" });
});
