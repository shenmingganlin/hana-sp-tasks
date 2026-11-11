// Real desktop-theme module; only the external resource SDK and timers are synthetic.
import assert from "node:assert/strict";
import test from "node:test";

const opts = { root: "X:/synthetic-theme/roaming", home: "X:/synthetic-theme/home" };
const SETTINGS = "settings.json";
const PREFS = "preferences.json";
const THEME = "theme.json";
let moduleId = 0;

async function fixture({ follow = false, theme = null } = {}) {
  const url = new URL("../../sp-tasks/lib/desktop-theme.js", import.meta.url);
  url.searchParams.set("expanded-theme-backend", String(++moduleId));
  const api = await import(url.href);
  const files = new Map([
    [SETTINGS, "{}"],
    [PREFS, JSON.stringify({ appearance: { theme: "midnight" } })],
    ...(theme === null ? [] : [[THEME, JSON.stringify(theme)]]),
  ]);
  const control = { follow, denyDelete: false, denyWrite: false, denyThemeStat: false, denyThemeRead: false };
  const calls = [];
  const warnings = [];
  let holdWrite = null;
  const missing = () => Object.assign(new Error("ENOENT: synthetic resource missing"), { code: "ENOENT" });
  const denied = (operation) => Object.assign(new Error(`SYNTHETIC_${operation}_DENIED`), { code: "CAPABILITY_DENIED" });
  // Background ticks resolve their own platform paths, but this boundary never opens them.
  // Only four known resource names are accepted; all data lives in this Map.
  const keyOf = (ref) => {
    assert.equal(ref.kind, "local-file");
    const normalized = ref.path.replaceAll("\\", "/");
    if (normalized.endsWith("/.hanako/user/preferences.json")) return PREFS;
    for (const name of [SETTINGS, THEME, `${THEME}.tmp`]) {
      if (normalized.endsWith(`/SP 桌面卡片/${name}`)) return name;
    }
    assert.fail("Unexpected resource outside the synthetic theme fixture");
  };
  const sdk = {
    config: { getAll: async () => ({ followDesktopTheme: control.follow }) },
    logger: { warn: async (message) => warnings.push(message) },
    resources: {
      async stat(ref) {
        const key = keyOf(ref);
        calls.push(["stat", key]);
        if (key === THEME && control.denyThemeStat) throw denied("STAT");
        if (!files.has(key)) throw missing();
        return { size: files.get(key).length, isFile: true, isDirectory: false };
      },
      async read(ref) {
        const key = keyOf(ref);
        calls.push(["read", key]);
        if (key === THEME && control.denyThemeRead) throw denied("READ");
        if (!files.has(key)) throw missing();
        return files.get(key);
      },
      async write(ref, body) {
        const key = keyOf(ref);
        calls.push(["write", key]);
        if (holdWrite) {
          const held = holdWrite;
          holdWrite = null;
          held.enter();
          await held.gate;
        }
        if (control.denyWrite) throw denied("WRITE");
        files.set(key, body);
      },
      async rename(from, to) {
        const source = keyOf(from), target = keyOf(to);
        calls.push(["rename", source, target]);
        if (!files.has(source)) throw missing();
        files.set(target, files.get(source));
        files.delete(source);
      },
      async delete(ref) {
        const key = keyOf(ref);
        calls.push(["delete", key]);
        if (control.denyDelete) throw denied("DELETE");
        if (!files.delete(key)) throw missing();
      },
    },
  };
  return {
    api, sdk, files, control, calls, warnings,
    holdNextWrite() {
      let enter, release;
      const entered = new Promise((resolve) => { enter = resolve; });
      const gate = new Promise((resolve) => { release = resolve; });
      holdWrite = { enter, gate };
      return { entered, release };
    },
    start() {
      let tick;
      const interval = globalThis.setInterval, timeout = globalThis.setTimeout;
      const platform = Object.getOwnPropertyDescriptor(process, "platform");
      try {
        Object.defineProperty(process, "platform", { value: "win32", configurable: true });
        globalThis.setInterval = (callback, ms) => {
          assert.equal(ms, 5000);
          tick = callback;
          return { unref() {} };
        };
        globalThis.setTimeout = (_callback, ms) => {
          assert.equal(ms, 2000);
          return { unref() {} };
        };
        api.startDesktopFollow(sdk);
      } finally {
        globalThis.setInterval = interval;
        globalThis.setTimeout = timeout;
        Object.defineProperty(process, "platform", platform);
      }
      assert.equal(typeof tick, "function", "background timer must register");
      return tick;
    },
  };
}

test("U04: a refused opt-out reports the deletion failure and leaves the override intact", async () => {
  const f = await fixture({ follow: true });
  await f.api.sync(f.sdk, true, opts);
  f.control.follow = false;
  f.control.denyDelete = true;
  const state = await f.api.sync(f.sdk, false, opts);
  assert.equal(state.follow, false);
  assert.equal(state.active, false);
  assert.deepEqual(JSON.parse(f.files.get(THEME)), { theme: "midnight", source: "任务台" });
  assert.match(state.error ?? "", /SYNTHETIC_DELETE_DENIED/, "must not report a successful cleanup");
});

test("U04: background cleanup retries until deletion permission recovers", async () => {
  const f = await fixture({ follow: true });
  const tick = f.start();
  await tick();
  assert.equal(f.files.has(THEME), true);
  f.control.follow = false;
  f.control.denyDelete = true;
  await f.api.sync(f.sdk, false, opts);
  await tick();
  await tick();
  assert.equal(f.files.has(THEME), true);
  f.control.denyDelete = false;
  await tick();
  assert.equal(f.files.has(THEME), false, "permission recovery must finish pending cleanup");
});

test("U04: failed explicit cleanup is retried even before the first background follow tick", async () => {
  const f = await fixture();
  const tick = f.start();
  await f.api.sync(f.sdk, true, opts);
  f.control.denyDelete = true;
  await f.api.sync(f.sdk, false, opts);
  f.control.denyDelete = false;
  await tick();
  assert.equal(f.files.has(THEME), false, "explicit opt-out must share pending cleanup with the timer");
});

test("U04: opt-out after an in-flight background write leaves no override", async () => {
  const f = await fixture({ follow: true });
  const tick = f.start();
  const held = f.holdNextWrite();
  const running = tick();
  await held.entered;
  f.control.follow = false;
  const stopping = f.api.sync(f.sdk, false, opts);
  // Let an unserialized opt-out reach completion before releasing the old write.
  await new Promise(setImmediate);
  held.release();
  await Promise.all([running, stopping]);
  assert.equal(f.files.has(THEME), false, "a stale background write must not undo opt-out");
});

test("U04: failed existence checks retain pending cleanup until resources recover", async () => {
  const f = await fixture({ follow: true });
  const tick = f.start();
  await tick();
  f.control.follow = false;
  f.control.denyThemeStat = true;
  await f.api.sync(f.sdk, false, opts);
  await tick();
  f.control.denyThemeStat = false;
  await tick();
  assert.equal(f.files.has(THEME), false, "denied stat is not proof that the override disappeared");
});

test("U04 guard: initially disabled follow does not delete an existing external override", async () => {
  const f = await fixture({ theme: { theme: "coral", source: "synthetic external app" } });
  const tick = f.start();
  await tick();
  await tick();
  assert.deepEqual(JSON.parse(f.files.get(THEME)), { theme: "coral", source: "synthetic external app" });
  assert.equal(f.calls.some(([op]) => op === "delete" || op === "write" || op === "rename"), false);
});

test("U04 guard: absent override is a successful opt-out without a delete call", async () => {
  const f = await fixture();
  const state = await f.api.sync(f.sdk, false, opts);
  assert.equal(state.active, false);
  assert.equal(state.error, null);
  assert.equal(f.calls.some(([op]) => op === "delete"), false);
});
