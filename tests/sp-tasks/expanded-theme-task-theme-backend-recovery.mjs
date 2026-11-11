// Real theme module with synthetic resource storage and a captured background timer.
// No filesystem/profile access, running SP process, or actual timers.
import assert from "node:assert/strict";
import test from "node:test";

let instance = 0;
const opts = { root: "X:/synthetic-theme-recovery/roaming", home: "X:/synthetic-theme-recovery/home" };
async function fixture() {
  const url = new URL("../../sp-tasks/lib/desktop-theme.js", import.meta.url);
  url.searchParams.set("expanded-theme-task-theme-backend-recovery", String(++instance));
  const api = await import(url.href);
  const files = new Map([
    ["settings.json", "{}"],
    ["preferences.json", JSON.stringify({ appearance: { theme: "midnight" } })],
  ]);
  const control = { follow: true, denyDelete: false, denyStat: false };
  const missing = () => Object.assign(new Error("ENOENT: synthetic resource absent"), { code: "ENOENT" });
  const denied = (op) => Object.assign(new Error(`SYNTHETIC_${op}_DENIED`), { code: "CAPABILITY_DENIED" });
  const key = (ref) => {
    assert.equal(ref.kind, "local-file");
    const name = ref.path.replaceAll("\\", "/").split("/").at(-1);
    assert.ok(["settings.json", "preferences.json", "theme.json", "theme.json.tmp"].includes(name));
    return name;
  };
  let heldWrite;
  const sdk = {
    config: { getAll: async () => ({ followDesktopTheme: control.follow }) },
    logger: { warn: async () => {} },
    resources: {
      async stat(ref) {
        const name = key(ref);
        if (name === "theme.json" && control.denyStat) throw denied("STAT");
        if (!files.has(name)) throw missing();
        return { isFile: true };
      },
      async read(ref) { const name = key(ref); if (!files.has(name)) throw missing(); return files.get(name); },
      async write(ref, body) {
        const name = key(ref);
        if (heldWrite) { const held = heldWrite; heldWrite = null; held.enter(); await held.gate; }
        files.set(name, body);
      },
      async rename(from, to) { const name = key(from); if (!files.has(name)) throw missing(); files.set(key(to), files.get(name)); files.delete(name); },
      async delete(ref) { const name = key(ref); if (control.denyDelete) throw denied("DELETE"); if (!files.delete(name)) throw missing(); },
    },
  };
  let tick;
  const platform = Object.getOwnPropertyDescriptor(process, "platform");
  const interval = globalThis.setInterval, timeout = globalThis.setTimeout;
  try {
    Object.defineProperty(process, "platform", { value: "win32", configurable: true });
    globalThis.setInterval = (fn) => { tick = fn; return { unref() {} }; };
    globalThis.setTimeout = () => ({ unref() {} });
    api.startDesktopFollow(sdk);
  } finally {
    Object.defineProperty(process, "platform", platform);
    globalThis.setInterval = interval;
    globalThis.setTimeout = timeout;
  }
  assert.equal(typeof tick, "function");
  return { api, sdk, files, control, tick,
    holdNextWrite() {
      let enter, release;
      const entered = new Promise((resolve) => { enter = resolve; });
      const gate = new Promise((resolve) => { release = resolve; });
      heldWrite = { enter, gate };
      return { entered, release };
    },
  };
}

// Catches trusting lastSkin + file existence after another writer changes the override.
test("U07 background follow repairs a changed override even when Hana has not changed theme", async () => {
  const f = await fixture();
  await f.tick();
  f.files.set("theme.json", JSON.stringify({ theme: "coral", source: "synthetic other writer" }));
  await f.tick();
  assert.equal(JSON.parse(f.files.get("theme.json")).theme, "midnight");
  assert.equal((await f.api.status(f.sdk, true, opts)).active, true);
});

test("U07 background follow repairs malformed existing override JSON", async () => {
  const f = await fixture();
  await f.tick();
  f.files.set("theme.json", "{invalid");
  await f.tick();
  assert.deepEqual(JSON.parse(f.files.get("theme.json")), { theme: "midnight", source: "任务台" });
});

// Catches status inferring success before an in-flight write has produced an override.
test("U07 a concurrent status read cannot claim an override that has not been written", async () => {
  const f = await fixture();
  const held = f.holdNextWrite();
  const writing = f.api.sync(f.sdk, true, opts);
  await held.entered;
  let pending;
  try { pending = await f.api.status(f.sdk, true, opts); }
  finally { held.release(); await writing; }
  assert.equal(pending.active, false);
  assert.ok(pending.error);
  assert.equal((await f.api.status(f.sdk, true, opts)).active, true);
});

// Catches the timer clearing its follow transition after a failed delete.
test("U04 a background-only opt-out retains its actual error and retries cleanup", async () => {
  const f = await fixture();
  await f.tick();
  f.control.follow = false;
  f.control.denyDelete = true;
  await f.tick();
  const failed = await f.api.status(f.sdk, false, opts);
  f.control.denyDelete = false;
  await f.tick();
  assert.equal(failed.follow, false);
  assert.equal(failed.active, false);
  assert.match(failed.error ?? "", /SYNTHETIC_DELETE_DENIED/);
  assert.equal(f.files.has("theme.json"), false);
  assert.equal((await f.api.status(f.sdk, false, opts)).error, null);
});

test("U04 failed cleanup stat exposes its actual error rather than treating denial as absence", async () => {
  const f = await fixture();
  await f.tick();
  f.control.follow = false;
  f.control.denyStat = true;
  const failed = await f.api.sync(f.sdk, false, opts);
  f.control.denyStat = false;
  await f.tick();
  assert.equal(failed.active, false);
  assert.match(failed.error ?? "", /SYNTHETIC_STAT_DENIED/);
  assert.equal(f.files.has("theme.json"), false);
});
