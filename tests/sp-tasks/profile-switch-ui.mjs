import assert from "node:assert/strict";
import test from "node:test";
import { backend, page } from "./expanded-settings-helper.mjs";

async function pageWithMissedRefresh(b) {
  let failNextSetup = false;
  const p = await page(b, async (route, init) => {
    if (route === "/bridge/setup" && failNextSetup) {
      failNextSetup = false;
      throw new Error("Synthetic post-switch status timeout");
    }
    const reply = await b.fetch(route, init);
    if (route === "/bridge/profile" && reply.ok) failNextSetup = true;
    return reply;
  });
  return p;
}

const profilePosts = (b) => b.posts.filter(({ path }) => path === "/bridge/profile");

test("a confirmed profile switch stays successful when its first status refresh times out", async () => {
  const b = await backend({ enabled: true, connected: true });
  const p = await pageWithMissedRefresh(b);
  const configReads = b.calls.filter(({ route, method }) => route === "/config" && method === "GET").length;
  await p.change("bridge-isolated", true);
  await p.click("bridge-profile-apply");
  assert.equal(b.config.bridgeIsolated, true);
  assert.equal(b.current().profile, "local-machine");
  assert.equal(p.get("bridge-isolated").value, "local-machine");
  assert.equal(p.get("bridge-isolated-status").dataset.fault, "false");
  assert.match(p.get("bridge-isolated-status").textContent, /已切换.*状态暂未刷新.*自动重试/);
  assert.equal(b.calls.filter(({ route, method }) => route === "/config" && method === "GET").length, configReads,
    "A post-switch read failure must not enter the failed-write rollback UI path");
  await p.tick();
  assert.equal(p.get("bridge-isolated-status").dataset.fault, "false");
  assert.match(p.get("bridge-isolated-status").textContent, /运行中/);
  assert.equal(profilePosts(b).length, 1, "Read recovery must never repeat the profile POST");
});

test("a saved pending profile keeps its short read retry when the status refresh times out", async () => {
  const b = await backend({ enabled: true, slowLocal: true, readyTimeoutMs: 1 });
  const p = await pageWithMissedRefresh(b);
  await p.change("bridge-isolated", true);
  await p.click("bridge-profile-apply");
  assert.equal(b.config.bridgeIsolated, true);
  assert.equal(b.current().profile, "local-machine");
  assert.equal(b.current().state, "starting");
  assert.equal(p.get("bridge-isolated-status").dataset.fault, "false");
  assert.match(p.get("bridge-isolated-status").textContent, /已保存.*正在启动.*状态暂未刷新/);
  assert.equal(p.timers.findLast((timer) => !timer.cancelled).ms, 3000);
  b.markReady();
  await p.tick();
  assert.equal(p.get("bridge-isolated-status").dataset.fault, "false");
  assert.match(p.get("bridge-isolated-status").textContent, /运行中/);
  assert.equal(profilePosts(b).length, 1);
});

test("a successful status read clears a stale profile fault style", async () => {
  const b = await backend({ enabled: true });
  const p = await page(b);
  p.get("bridge-isolated-status").dataset.fault = "true";
  await p.tick();
  assert.equal(p.get("bridge-isolated-status").dataset.fault, "false");
  assert.match(p.get("bridge-isolated-status").textContent, /运行中/);
});

test("a genuine rejected profile POST keeps its failure until a new explicit switch succeeds", async () => {
  let denyLocal = true;
  const b = await backend({ enabled: true, denyStart: (profile) => denyLocal && profile === "local-machine" });
  const p = await page(b);
  await p.change("bridge-isolated", true);
  await p.click("bridge-profile-apply");
  const failure = p.get("bridge-isolated-status").textContent;
  assert.equal(b.config.bridgeIsolated, false);
  assert.equal(b.current().profile, "native");
  assert.equal(p.get("bridge-isolated-status").dataset.fault, "true");
  assert.match(failure, /切换失败/);
  await p.tick();
  assert.equal(p.get("bridge-isolated-status").dataset.fault, "true");
  assert.equal(p.get("bridge-isolated-status").textContent, failure,
    "A healthy old runtime does not mean the requested mode switch succeeded");
  assert.equal(profilePosts(b).length, 1);
  denyLocal = false;
  await p.change("bridge-isolated", true);
  await p.click("bridge-profile-apply");
  assert.equal(b.current().profile, "local-machine");
  assert.equal(b.config.bridgeIsolated, true);
  assert.equal(p.get("bridge-isolated-status").dataset.fault, "false");
  await p.tick();
  assert.equal(p.get("bridge-isolated-status").dataset.fault, "false");
  assert.equal(profilePosts(b).length, 2);
});
