import assert from "node:assert/strict";
import test from "node:test";
import { backend, page, firstPaint, deferred, drain, response } from "./expanded-settings-helper.mjs";

// Each regression exercises the real page or registered index route. All I/O is synthetic.
test("recovery card uses an explicit pairing action without auto-installation", async () => {
  const b = await backend();
  const p = await page(b);
  assert.equal(p.get("bridge-recovery-title")?.textContent, "尚未配对 SP");
  assert.equal(p.get("bridge-recovery-action")?.textContent, "启用并显示配对码");
  assert.equal(b.profiles.length, 0);
  await p.click("bridge-recovery-action");
  assert.equal(b.profiles.length, 1);
  assert.match(p.get("bridge-code").value, /^HANA-SP1\./);
});

test("onboarding route checks health without fetching task snapshots or configuring SP", async () => {
  const b = await backend({ enabled: true, connected: true });
  b.commands.length = 0;
  const health = await (await b.fetch("/connection/health")).json();
  const connection = await (await b.fetch("/bridge/connection")).json();
  assert.deepEqual(health, { ok: true, rest: { state: "ready" } });
  assert.equal(connection.bridge.connected, true);
  assert.equal(b.commands.length, 0, "Connection view must not issue preferences/UI business commands");
  assert.equal(b.posts.length, 0);
});

test("host update failure is explained on both read-only views and retry reuses the existing pairing", async () => {
  let blocked = true;
  const marker = "private-helper-error-sentinel";
  const b = await backend({ enabled: true, runtimeError: () => blocked
    ? Object.assign(new Error(marker), { code: "APP_RUNTIME_SANDBOX_UNAVAILABLE" }) : null });
  const attempted = b.profiles.length;
  for (const route of ["/bridge/connection", "/bridge/setup"]) {
    const report = await (await b.fetch(route)).json();
    assert.equal(report.bridge.enabled, true);
    assert.equal(report.requirements.nativeIdentity, "not-checked");
    assert.match(report.runtimeHelp.prompt, /--native-identity-status/);
    assert.doesNotMatch(JSON.stringify(report), new RegExp(`${marker}|HANA-SP1\\.|${"c".repeat(43)}|${"p".repeat(43)}`));
  }
  assert.equal(b.profiles.length, attempted, "Read-only diagnostics never retry a runtime start");
  blocked = false;
  const response = await b.fetch("/bridge/retry", { method: "POST" });
  const result = await response.json();
  assert.equal(response.status, 200);
  assert.equal(result.bridge.running, true);
  assert.equal(result.pairingCode, undefined);
  assert.equal(b.profiles.length, attempted + 1);
  assert.equal(b.profiles.at(-1), "native");
  assert.equal(b.commits.length, 0);
  const fresh = await (await b.fetch("/bridge/connection")).json();
  assert.equal(fresh.bridge.configured, true);
  assert.equal(fresh.runtimeHelp, undefined);
});

test("retrying while host still fails is sanitized and never changes the mode", async () => {
  const b = await backend({ enabled: true, runtimeError: () => Object.assign(new Error("private-sentinel"), { code: "APP_RUNTIME_NATIVE_IDENTITY_NOT_READY" }) });
  const res = await b.fetch("/bridge/retry", { method: "POST" });
  assert.equal(res.status, 503);
  const result = await res.json();
  assert.equal(result.code, "APP_RUNTIME_NATIVE_IDENTITY_NOT_READY");
  assert.doesNotMatch(JSON.stringify(result), /private-sentinel|HANA-SP1/);
  assert.ok(b.profiles.every(profile => profile === "native"));
  assert.equal(b.commits.length, 0);
});

test("retry refuses a disabled bridge instead of generating credentials or starting it", async () => {
  const b = await backend();
  const res = await b.fetch("/bridge/retry", { method: "POST" });
  assert.equal(res.status, 409);
  assert.equal((await res.json()).code, "SP_BRIDGE_DISABLED");
  assert.equal(b.profiles.length, 0);
});

test("the recovery UI opens its guide without writes, then explicitly retries and withdraws old help", async () => {
  let blocked = true;
  const b = await backend({ enabled: true, runtimeError: () => blocked
    ? Object.assign(new Error("private-sentinel"), { code: "APP_RUNTIME_SANDBOX_UNAVAILABLE" }) : null });
  const p = await page(b);
  assert.equal(p.get("bridge-runtime-help").hidden, false);
  assert.match(p.get("bridge-runtime-prompt").value, /APP_RUNTIME_SANDBOX_UNAVAILABLE/);
  await p.click("bridge-recovery-action");
  assert.equal(p.get("bridge-help").open, true);
  assert.equal(b.posts.length, 0);
  blocked = false;
  b.setConnected(true);
  await p.click("bridge-runtime-retry");
  assert.deepEqual(b.posts.map(post => post.path), ["/bridge/retry"]);
  assert.equal(p.get("bridge-runtime-help").hidden, true);
  assert.equal(p.get("bridge-runtime-prompt").value, "");
  assert.equal(p.get("bridge-code").value, "");
  assert.match(p.get("bridge-summary").textContent, /已连接/);
});

test("an initial pairing start failure immediately exposes host help without another pairing attempt", async () => {
  const b = await backend({ runtimeError: () => Object.assign(new Error("private-sentinel"), { code: "APP_RUNTIME_SANDBOX_UNAVAILABLE" }) });
  const p = await page(b);
  await p.bridgeAction("pair");
  assert.equal(p.get("bridge-runtime-help").hidden, false);
  assert.equal(p.get("bridge-runtime-retry").disabled, false);
  assert.equal(p.get("bridge-code-field").hidden, true);
  assert.deepEqual(b.posts.map(post => post.path), ["/bridge/pair"]);
  assert.doesNotMatch(p.get("bridge-runtime-prompt").value, /private-sentinel|HANA-SP1\./);
});

test("local-machine recovery preserves the saved profile without offering Windows identity repair", async () => {
  let blocked = true;
  const b = await backend({ enabled: true, config: { bridgeIsolated: true }, runtimeError: () => blocked
    ? Object.assign(new Error("private-sentinel"), { code: "APP_RUNTIME_SANDBOX_UNAVAILABLE" }) : null });
  const report = await (await b.fetch("/bridge/connection")).json();
  assert.doesNotMatch(JSON.stringify(report.runtimeHelp), /1306|--native-identity/);
  blocked = false;
  const result = await (await b.fetch("/bridge/retry", { method: "POST" })).json();
  assert.equal(result.bridge.desiredProfile, "local-machine");
  assert.equal(result.bridge.observedProfile, "local-machine");
  assert.equal(b.config.bridgeIsolated, true);
  assert.equal(b.commits.length, 0);
});

test("a pairing response from before hide cannot reveal a code after returning", async () => {
  const b = await backend();
  const entered = deferred(), release = deferred();
  const p = await page(b, async (route, init) => {
    if (route === "/bridge/pair") { entered.resolve(); await release.promise; }
    return b.fetch(route, init);
  });
  const pairing = p.bridgeAction("pair");
  await entered.promise;
  await p.visibility(true);
  assert.equal(p.get("bridge-code").value, "");
  await p.visibility(false);
  release.resolve(); await pairing; await drain();
  assert.equal(p.get("bridge-code-field").hidden, true);
  assert.equal(p.get("bridge-code").value, "");
  assert.equal(b.posts.filter(({ path }) => path === "/bridge/pair").length, 1);
});

test("every setup read carries an eight-second deadline", async () => {
  const b = await backend();
  const reads = [], deadlines = [];
  await page(b, async (route, init) => {
    if (["/bridge/setup", "/bridge/connection"].includes(route)) reads.push({ route, signal: init?.signal });
    return b.fetch(route, init);
  }, { signalApi: { timeout: (ms) => { deadlines.push(ms); return new AbortController().signal; } } });
  assert.ok(reads.length >= 1);
  assert.ok(reads.every(read => read.signal instanceof AbortSignal));
  assert.ok(deadlines.length >= 1 && deadlines.every(ms => ms === 8000));
});

test("fresh settings withdraw automation readiness changed by another view", async () => {
  const b = await backend({ enabled: true, connected: true, config: { enableUiAutomation: true } });
  const p = await page(b);
  assert.equal(p.get("enable-ui-automation").checked, true);
  assert.equal(p.badge(), "可用");
  b.config.enableUiAutomation = false;
  await p.tick();
  assert.equal(p.get("enable-ui-automation").checked, false);
  assert.notEqual(p.badge(), "可用");
});

test("settings loads without a tutorial entry or card-open side effects", async () => {
  const b = await backend();
  const p = await page(b);
  assert.equal(p.cardOpens.length, 0);
  assert.equal(p.get("open-task-guide"), undefined);
  assert.equal(p.get("task-guide-status"), undefined);
  assert.ok(p.get("bridge-pair"), "Connection controls remain available");
  assert.equal(b.posts.length, 0);
});

test("local-machine warning names absent filesystem isolation before the toggle", async () => {
  const { readFile } = await import("node:fs/promises");
  const html = await readFile(new URL("../../sp-tasks/ui/settings.html", import.meta.url), "utf8");
  assert.match(html, /local-machine[\s\S]{0,600}无文件系统隔离/);
});

test("U01 denied local-machine start restores the saved and live native profile", async () => {
  const b = await backend({ enabled: true, denyLocal: true });
  const p = await page(b);
  await p.change("bridge-isolated", true);
  await p.click("bridge-profile-apply");
  assert.equal(b.config.bridgeIsolated, false, "A rejected switch must really restore the saved profile");
  assert.equal(b.current()?.profile, "native");
  assert.equal(p.get("bridge-isolated").checked, false);
  assert.equal(p.get("bridge-isolated-status").dataset.fault, "true");
  assert.equal((await (await b.fetch("/bridge/pair", { method: "POST" })).json()).ok, true);
  assert.equal(b.profiles.at(-1), "native", "The next start must not reuse the rejected profile");
});

test("stop failure leaves the saved and observed profile unchanged", async () => {
  const b = await backend({ enabled: true, denyStop: true });
  const reply = await (await b.fetch("/bridge/profile", { method: "POST", body: JSON.stringify({ isolated: true }) })).json();
  assert.equal(reply.ok, false);
  assert.equal(b.config.bridgeIsolated, false);
  assert.equal(b.current()?.profile, "native");
  assert.equal(b.commits.filter((entry) => entry.key === "bridgeIsolated").length, 0, "Do not persist an unconfirmed profile");
});

test("concurrent profile routes keep saved preference aligned with the last observed runtime", async () => {
  const entered = deferred(), release = deferred(), secondSaved = deferred();
  const b = await backend({ enabled: true, beforeConfigSet: async (key, value) => {
    if (key !== "bridgeIsolated") return;
    if (value === true) { entered.resolve(); await release.promise; }
    else secondSaved.resolve();
  } });
  const profile = (isolated) => b.fetch("/bridge/profile", { method: "POST", body: JSON.stringify({ isolated }) });
  const first = profile(true);
  await entered.promise;
  const second = profile(false);
  await Promise.race([secondSaved.promise, new Promise((resolve) => setTimeout(resolve, 60))]);
  release.resolve();
  const [a, c] = await Promise.all([first, second]);
  assert.equal((await a.json()).ok, true); assert.equal((await c.json()).ok, true);
  assert.equal(b.config.bridgeIsolated, false);
  assert.equal(b.current()?.profile, "native");
});

test("a slow but valid replacement stays starting instead of rolling back to native", async () => {
  const b = await backend({ enabled: true, slowLocal: true, readyTimeoutMs: 50 });
  const p = await page(b);
  await p.change("bridge-isolated", true);
  await p.click("bridge-profile-apply");
  assert.equal(b.current()?.profile, "local-machine");
  assert.equal(b.current()?.state, "starting");
  assert.equal(b.config.bridgeIsolated, true);
  assert.match(p.get("bridge-isolated-status").textContent, /正在启动|等待就绪/);
  b.markReady();
  const setup = await (await b.fetch("/bridge/setup")).json();
  assert.equal(setup.bridge.running, true);
  assert.equal(setup.bridge.observedProfile, "local-machine");
});

test("U01 rollback storage denial leaves checkbox matching saved profile and reports failure", async () => {
  const b = await backend({ enabled: true, denyRollback: true, failConfigAfterWrite: true });
  const p = await page(b);
  await p.change("bridge-isolated", true);
  await p.click("bridge-profile-apply");
  assert.equal(b.config.bridgeIsolated, true);
  assert.equal(p.get("bridge-isolated").checked, true, "Do not claim a checkbox-only rollback");
  assert.equal(p.get("bridge-isolated-status").dataset.fault, "true");
});

test("U02 healthy REST startup renders the saved local-machine profile", async () => {
  const b = await backend({ enabled: true, config: { bridgeIsolated: true } });
  const p = await page(b);
  assert.equal(p.get("verdict").dataset.state, "ok");
  assert.equal(b.current().profile, "local-machine");
  assert.equal(p.get("bridge-isolated").checked, true);
});

test("U03 automation save locks the switch until the request commits before a later disable", async () => {
  const b = await backend();
  const entered = deferred(), release = deferred();
  const p = await page(b, async (route, init) => {
    if (route === "/config" && init?.method === "POST" && JSON.parse(init.body).enableUiAutomation === true) { entered.resolve(); await release.promise; }
    return b.fetch(route, init);
  });
  assert.equal(p.get("enable-ui-automation").checked, false, "Automation defaults OFF");
  const enabling = p.change("enable-ui-automation", true);
  await entered.promise;
  const locked = p.get("enable-ui-automation").disabled;
  release.resolve(); await enabling;
  assert.equal(locked, true, "A pending enable cannot race a user disable");
  await p.change("enable-ui-automation", false);
  assert.equal(b.config.enableUiAutomation, false);
  assert.equal(p.get("enable-ui-automation").checked, false);
  assert.deepEqual(b.commits.filter((c) => c.key === "enableUiAutomation").map((c) => c.value), [true, false]);
});

test("U05 three-second waiting polls preserve the pairing code until connected", async () => {
  const b = await backend();
  const p = await page(b);
  await p.click("bridge-pair");
  const code = p.get("bridge-code").value;
  assert.match(code, /^HANA-SP1\./);
  await p.tick();
  assert.equal(p.get("bridge-code").value, code);
  assert.equal(p.get("bridge-code-field").hidden, false);
  await p.tick();
  assert.equal(p.get("bridge-code").value, code);
  b.setConnected(true);
  await p.tick();
  assert.equal(p.get("bridge-code").value, "");
  assert.equal(p.get("bridge-code-field").hidden, true);
});

test("U05 explicit invalidation and disable still clear the pairing credential", async () => {
  const b = await backend();
  const p = await page(b);
  await p.click("bridge-pair");
  p.get("bridge-hide").listeners.click();
  assert.equal(p.get("bridge-code").value, "");
  await p.click("bridge-pair");
  await p.click("bridge-disable");
  assert.equal(p.get("bridge-code").value, "");
  assert.equal(p.get("bridge-code-field").hidden, true);
});

test("a transition in progress reads as starting, never as a permission fault", async () => {
  const b = await backend({ enabled: true, connected: true });
  const real = await (await b.fetch("/bridge/connection")).json();
  const p = await page(b, async (route, init) => {
    if (route === "/bridge/connection" || route === "/bridge/setup") return response({ ...real,
      bridge: { ...real.bridge, transitioning: true, running: false, connected: false, runtimeState: null },
      pairing: { state: "waiting" },
      recovery: { kind: "starting", title: "桥接正在启动", detail: "首次启动可能需要一分钟。", action: "wait" } });
    return b.fetch(route, init);
  });
  await p.tick();
  assert.equal(p.get("bridge-overview").dataset.state, "wait");
  assert.doesNotMatch(p.get("bridge-status").textContent, /权限|native 身份/);
  assert.equal(p.get("bridge-status").dataset.fault, "false");
});

test("a connected page observes disconnection without a manual click or mutation", async () => {
  const b = await backend({ enabled: true, connected: true });
  const p = await page(b);
  b.setConnected(false);
  await p.tick();
  assert.doesNotMatch(p.get("bridge-summary").textContent, /^已连接/);
  assert.equal(b.posts.length, 0);
});

test("settings heartbeat withdraws a stale basic REST verdict without fetching tasks", async () => {
  const b = await backend({ enabled: true, connected: true });
  const p = await page(b, async (route, init) => route === "/connection/health"
    ? response({ ok: true, rest: { state: "offline", code: "SP_API_DISABLED" } }) : b.fetch(route, init));
  assert.equal(p.get("verdict").dataset.state, "ok");
  await p.tick();
  assert.notEqual(p.get("verdict").dataset.state, "ok");
  assert.match(p.get("verdict-text").textContent, /未连通/);
  assert.equal(b.posts.length, 0);
});

test("status heartbeats are abortable and a failed read withdraws stale readiness", async () => {
  const b = await backend({ enabled: true, connected: true });
  let signal;
  const p = await page(b, async (route, init) => {
    if (route === "/bridge/connection" || route === "/bridge/setup") { signal = init?.signal; throw new Error("Synthetic timeout"); }
    return b.fetch(route, init);
  });
  await p.tick();
  assert.ok(signal instanceof AbortSignal, "The SDK fetch must receive a bounded abort signal");
  assert.notEqual(p.get("bridge-overview").dataset.state, "ok");
  assert.equal(b.posts.length, 0);
});

test("one pair click keeps its code across a slow start without another POST", async () => {
  const b = await backend({ config: { bridgeIsolated: true }, slowLocal: true, readyTimeoutMs: 5 });
  const p = await page(b);
  await p.click("bridge-pair");
  assert.match(p.get("bridge-code").value, /^HANA-SP1\./);
  assert.equal(p.get("bridge-overview").dataset.state, "wait");
  b.markReady();
  await p.tick();
  assert.equal(p.get("bridge-code-field").hidden, false);
  assert.equal(b.posts.filter(entry => entry.path === "/bridge/pair").length, 1);
});

test("choosing local-machine does not change modes until explicit confirmation", async () => {
  const b = await backend({ enabled: true, connected: true });
  const p = await page(b);
  await p.change("bridge-isolated", true);
  assert.equal(b.posts.length, 0);
  assert.equal(b.current().profile, "native");
  assert.match(p.get("bridge-isolated-status").textContent, /无文件系统隔离/);
  await p.click("bridge-profile-apply");
  assert.equal(b.current().profile, "local-machine");
  assert.match(p.get("bridge-profile-observed").textContent, /local-machine/);
});

test("U06 stale initial theme GET cannot overwrite a successful later user save", async () => {
  const b = await backend(); b.holdInitialStat();
  const opening = page(b);
  await b.statEntered;
  const p = await opening;
  const toggle = p.get("follow-desktop-theme");
  toggle.checked = true;
  toggle.listeners.change();
  await drain();
  assert.equal(b.config.followDesktopTheme, true);
  assert.equal(toggle.checked, true);
  b.releaseStat(); await drain();
  assert.equal(toggle.checked, true, "Old follow=false snapshot must be discarded");
  assert.equal(p.get("desktop-theme-status").dataset.fault, "false");
});

test("concurrent desktop theme saves keep the persisted preference and override in the same order", { timeout: 2000 }, async () => {
  const entered = deferred(), release = deferred();
  const b = await backend({ afterConfigSet: async (key, value) => {
    if (key === "followDesktopTheme" && value === true) { entered.resolve(); await release.promise; }
  } });
  const post = (follow) => b.fetch("/desktop-theme", { method: "POST", body: JSON.stringify({ follow }) });
  const enabling = post(true);
  await entered.promise;
  let disableFinished = false;
  const disabling = post(false).then((reply) => { disableFinished = true; return reply; });
  const tick = b.timers.find((timer) => timer.ms === 5000)?.fn;
  assert.equal(typeof tick, "function");
  let tickFinished = false;
  const background = tick().then(() => { tickFinished = true; });
  let disabledDuringEnable, tickDuringEnable;
  try { await drain(); disabledDuringEnable = disableFinished; tickDuringEnable = tickFinished; }
  finally { release.resolve(); }
  const [enabled, disabled] = await Promise.all([enabling, disabling, background]);
  assert.equal((await enabled.json()).ok, true);
  assert.equal((await disabled.json()).follow, false);
  assert.equal(b.config.followDesktopTheme, false);
  const themeFile = [...b.files.keys()].find((name) => name.endsWith("/theme.json"));
  assert.equal(themeFile, undefined, "A late enabling response must not recreate the disabled override");
  assert.equal(disabledDuringEnable, false, "The second save must wait for the whole first save");
  assert.equal(tickDuringEnable, false, "Background follow must not observe half a preference save");
  await tick(); await tick();
  assert.equal([...b.files.keys()].some((name) => name.endsWith("/theme.json")), false);
  const observed = await (await b.fetch("/desktop-theme")).json();
  assert.equal(observed.follow, false);
  assert.equal(observed.error, null);
});

test("a failed desktop theme preference save releases the queue for the next save", { timeout: 2000 }, async () => {
  let deny = true;
  const b = await backend({ failConfig: (key) => key === "followDesktopTheme" && deny });
  const post = (follow) => b.fetch("/desktop-theme", { method: "POST", body: JSON.stringify({ follow }) });
  const rejected = await post(true);
  assert.equal(rejected.status, 500);
  assert.equal((await rejected.json()).ok, false);
  assert.equal(b.config.followDesktopTheme, false);
  assert.equal([...b.files.keys()].some((name) => name.endsWith("/theme.json")), false);
  deny = false;
  const recovered = await (await post(true)).json();
  assert.equal(recovered.ok, true);
  assert.equal(recovered.active, true);
  assert.equal(b.config.followDesktopTheme, true);
  assert.equal((await (await post(false)).json()).follow, false);
  assert.equal([...b.files.keys()].some((name) => name.endsWith("/theme.json")), false);
});

for (const committed of [false, true]) {
  test(`desktop theme opt-out rejected ${committed ? "after" : "before"} commit reconciles the actual preference`, { timeout: 2000 }, async () => {
    let rejectSave = false;
    const reject = async (key, value) => {
      if (rejectSave && key === "followDesktopTheme" && value === false) throw new Error("Synthetic theme save acknowledgement lost");
    };
    const b = await backend(committed ? { afterConfigSet: reject } : { beforeConfigSet: reject });
    const post = (follow) => b.fetch("/desktop-theme", { method: "POST", body: JSON.stringify({ follow }) });
    const hasTheme = () => [...b.files.keys()].some((name) => name.endsWith("/theme.json"));
    assert.equal((await (await post(true)).json()).active, true);
    rejectSave = true;
    const rejected = await post(false);
    assert.equal(rejected.status, 500);
    assert.equal((await rejected.json()).error, "Synthetic theme save acknowledgement lost");
    assert.equal(b.config.followDesktopTheme, !committed);
    assert.equal(hasTheme(), !committed, "Reconcile the persisted value without treating a failed acknowledgement as an uncommitted save");
    const tick = b.timers.find((timer) => timer.ms === 5000).fn;
    await tick(); await tick();
    const observed = await (await b.fetch("/desktop-theme")).json();
    assert.equal(observed.follow, !committed);
    assert.equal(observed.error, null);
    rejectSave = false;
    assert.equal((await (await post(false)).json()).follow, false);
    assert.equal(hasTheme(), false);
    assert.equal((await (await post(true)).json()).active, true, "A rejected save must not poison the queue");
  });
}

test("desktop theme enable with a lost committed acknowledgement follows the persisted true value", { timeout: 2000 }, async () => {
  const b = await backend({ afterConfigSet: async (key, value) => {
    if (key === "followDesktopTheme" && value === true) throw new Error("Synthetic enable acknowledgement lost");
  } });
  const post = (follow) => b.fetch("/desktop-theme", { method: "POST", body: JSON.stringify({ follow }) });
  const rejected = await post(true);
  assert.equal(rejected.status, 500);
  assert.equal((await rejected.json()).error, "Synthetic enable acknowledgement lost");
  assert.equal(b.config.followDesktopTheme, true);
  assert.equal((await (await b.fetch("/desktop-theme")).json()).active, true);
  assert.equal((await (await post(false)).json()).follow, false);
  assert.equal([...b.files.keys()].some((name) => name.endsWith("/theme.json")), false);
});

test("desktop theme cleanup after a lost committed opt-out acknowledgement keeps retrying deletion", { timeout: 2000 }, async () => {
  const b = await backend({ afterConfigSet: async (key, value) => {
    if (key === "followDesktopTheme" && value === false) throw new Error("Synthetic disable acknowledgement lost");
  } });
  const post = (follow) => b.fetch("/desktop-theme", { method: "POST", body: JSON.stringify({ follow }) });
  await post(true);
  b.denyDelete(true);
  const rejected = await post(false);
  assert.equal(rejected.status, 500);
  assert.equal((await rejected.json()).error, "Synthetic disable acknowledgement lost", "Preserve the original save failure");
  const failed = await (await b.fetch("/desktop-theme")).json();
  assert.equal(failed.follow, false);
  assert.match(failed.error ?? "", /Synthetic permission denied/);
  const tick = b.timers.find((timer) => timer.ms === 5000).fn;
  await tick();
  assert.equal([...b.files.keys()].some((name) => name.endsWith("/theme.json")), true);
  b.denyDelete(false);
  await tick();
  assert.equal([...b.files.keys()].some((name) => name.endsWith("/theme.json")), false);
  assert.equal((await (await b.fetch("/desktop-theme")).json()).error, null);
  assert.equal((await (await post(true)).json()).active, true);
});

for (const unknown of ["read failure", "nonboolean value"]) {
  test(`desktop theme save with ${unknown} keeps uncertainty visible until the actual setting can be reconciled`, { timeout: 2000 }, async () => {
    let uncertain = false;
    const b = await backend({
      afterConfigSet: async (key, value) => {
        if (key === "followDesktopTheme" && value === false) { uncertain = true; throw new Error("Synthetic uncertain acknowledgement"); }
      },
      readConfig: async (config) => {
        if (uncertain && unknown === "read failure") throw new Error("Synthetic config read unavailable");
        return uncertain ? { ...config, followDesktopTheme: "unknown" } : config;
      },
    });
    const post = (follow) => b.fetch("/desktop-theme", { method: "POST", body: JSON.stringify({ follow }) });
    const hasTheme = () => [...b.files.keys()].some((name) => name.endsWith("/theme.json"));
    await post(true);
    const rejected = await post(false);
    assert.equal(rejected.status, 500);
    assert.equal((await rejected.json()).error, "Synthetic uncertain acknowledgement");
    assert.equal(b.config.followDesktopTheme, false);
    assert.equal(hasTheme(), true, "An unknown saved value must not authorize removing the override");
    const tick = b.timers.find((timer) => timer.ms === 5000).fn;
    await tick();
    assert.equal(hasTheme(), true);
    uncertain = false;
    const pending = await (await b.fetch("/desktop-theme")).json();
    assert.equal(pending.follow, false);
    assert.ok(pending.error, "Do not claim successful opt-out while reconciliation is pending");
    await tick(); await tick();
    assert.equal(hasTheme(), false);
    assert.equal((await (await b.fetch("/desktop-theme")).json()).error, null);
    assert.equal((await (await post(true)).json()).active, true);
  });
}

test("U08 one automation disable refreshes the capability badge without a manual refresh", async () => {
  const b = await backend({ enabled: true, connected: true, config: { enableUiAutomation: true } });
  const p = await page(b);
  await p.bridgeAction("status");
  assert.equal(p.badge(), "可用");
  await p.change("enable-ui-automation", false);
  assert.equal(b.config.enableUiAutomation, false);
  assert.equal(p.badge(), "需开启实验功能");
});

test("U08 an older in-flight setup read cannot resurrect an enabled badge after disable", async () => {
  const b = await backend({ enabled: true, connected: true, config: { enableUiAutomation: true } });
  const entered = deferred(), release = deferred();
  let holdNext = false;
  const p = await page(b, async (route, init) => {
    const result = await b.fetch(route, init);
    if (route === "/bridge/setup" && holdNext) {
      holdNext = false;
      entered.resolve();
      await release.promise;
    }
    return result;
  });
  holdNext = true;
  const oldRead = p.bridgeAction("status");
  await entered.promise;
  const toggle = p.get("enable-ui-automation");
  toggle.checked = false;
  await toggle.listeners.change();
  assert.equal(b.config.enableUiAutomation, false);
  release.resolve();
  await oldRead;
  assert.equal(toggle.checked, false, "An older setup is not a new user intent");
  assert.equal(p.badge(), "需开启实验功能");
});

test("U09 unrelated automation save and failed-diagnosis reload preserve an unsubmitted token draft", async () => {
  const b = await backend({ authFail: true });
  const p = await page(b);
  assert.equal(p.get("manual").hidden, false);
  p.get("accessToken").value = "synthetic-unsaved-draft";
  await p.change("enable-ui-automation", true);
  assert.equal(p.get("accessToken").value, "synthetic-unsaved-draft");
  assert.equal(b.config.accessToken, "synthetic-old-token");
  assert.deepEqual(b.posts.filter((post) => post.path === "/config").map((post) => post.body), [{ enableUiAutomation: true }]);
});

test("only an explicit settings enable configures the connected plugin", async () => {
  const b = await backend({ enabled: true, connected: true, realExecutor: true });
  await b.fetch("/config", { method: "POST", body: JSON.stringify({ enableUiAutomation: true }) });
  assert.equal(b.commands.filter((call) => call.op === "ui.configure").length, 1);
  await b.callTool("sp_tasks_capabilities");
  assert.equal(b.commands.filter((call) => call.op === "ui.configure").length, 1);
});

test("read-only setup and capability discovery never configure the SP plugin", async () => {
  const b = await backend({ enabled: true, connected: true, realExecutor: true, config: { enableUiAutomation: true } });
  await b.fetch("/bridge/setup");
  await b.callTool("sp_tasks_capabilities");
  await b.callTool("sp_tasks_ui_automation", { action: "status" });
  assert.deepEqual(b.commands.filter((call) => call.op === "ui.configure"), []);
});

test("U10 only explicit settings writes reactivate a reloaded plugin", async () => {
  const previous = globalThis.document;
  globalThis.document = { querySelector: (selector) => selector === "app-root" ? {} : null };
  try {
    const b = await backend({ enabled: true, connected: true, realExecutor: true, config: { enableUiAutomation: true } });
    for (let n = 0; n < 2; n++) {
      const before = await b.callTool("sp_tasks_capabilities");
      assert.equal(before.capabilities.find((c) => c.id === "ui_automation").status, "unknown");
      await b.fetch("/config", { method: "POST", body: JSON.stringify({ enableUiAutomation: true }) });
      const result = await b.callTool("sp_tasks_capabilities");
      assert.equal(result.capabilities.find((c) => c.id === "ui_automation").status, "ready");
      b.reloadPlugin();
    }
  } finally { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; }
});

test("U10 SP_UI_DISABLED is not reported as an incompatible SP or selector version", async () => {
  const b = await backend({ enabled: true, connected: true, probeDisabled: true, config: { enableUiAutomation: true } });
  const result = await b.callTool("sp_tasks_capabilities");
  const capability = result.capabilities.find((c) => c.id === "ui_automation");
  assert.equal(capability.available, false);
  assert.equal(capability.status, "unknown");
  assert.doesNotMatch(capability.reason, /需要更新 SP|需要升级/);
});

test("U10 capability discovery never configures or probes when the user's switch is off", async () => {
  const b = await backend({ enabled: true, connected: true, realExecutor: true });
  const result = await b.callTool("sp_tasks_capabilities");
  assert.equal(result.capabilities.find((c) => c.id === "ui_automation").status, "needs_setting");
  assert.deepEqual(b.commands.filter((c) => c.op.startsWith("ui.")), []);
});

test("U10 closing a previously authorized session blocks later discovery and explicit probes", async () => {
  const previous = globalThis.document;
  globalThis.document = { querySelector: (selector) => selector === "app-root" ? {} : null };
  try {
    const b = await backend({ enabled: true, connected: true, realExecutor: true, config: { enableUiAutomation: true } });
    await b.fetch("/config", { method: "POST", body: JSON.stringify({ enableUiAutomation: true }) });
    const enabled = await b.callTool("sp_tasks_capabilities");
    assert.equal(enabled.capabilities.find((c) => c.id === "ui_automation").status, "ready");
    await b.fetch("/config", { method: "POST", body: JSON.stringify({ enableUiAutomation: false }) });
    b.commands.length = 0;
    const disabled = await b.callTool("sp_tasks_capabilities");
    assert.equal(disabled.capabilities.find((c) => c.id === "ui_automation").status, "needs_setting");
    const probe = await b.callTool("sp_tasks_ui_automation", { action: "probe" });
    assert.equal(probe.enabled, false);
    assert.equal(probe.probe, null);
    assert.deepEqual(b.commands.filter((c) => c.op.startsWith("ui.")), []);
  } finally { if (previous === undefined) delete globalThis.document; else globalThis.document = previous; }
});

test("theme errors take priority even when desktop discovery also fails", async () => {
  const b = await backend();
  const p = await page(b, (route, init) => route === "/desktop-theme"
    ? response({ ok: true, found: false, follow: false, active: false, error: "Synthetic cleanup denied" }) : b.fetch(route, init));
  assert.equal(p.get("desktop-theme-status").dataset.fault, "true");
  assert.match(p.get("desktop-theme-status").textContent, /Synthetic cleanup denied/);
});

test("theme cleanup errors returned by the backend stay visible rather than claiming restoration", async () => {
  const b = await backend();
  const p = await page(b, (route, init) => route === "/desktop-theme" && init?.method === "POST"
    ? response({ ok: true, found: true, follow: false, active: false, error: "Synthetic cleanup denied" }) : b.fetch(route, init));
  p.get("follow-desktop-theme").checked = false;
  p.get("follow-desktop-theme").listeners.change(); await drain();
  assert.equal(p.get("desktop-theme-status").dataset.fault, "true");
  assert.match(p.get("desktop-theme-status").textContent, /Synthetic cleanup denied/);
});
