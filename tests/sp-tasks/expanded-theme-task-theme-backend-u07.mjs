// Real theme status/sync against synthetic SDK resources; never read actual profiles.
import assert from "node:assert/strict";
import test from "node:test";
import { status, sync } from "../../sp-tasks/lib/desktop-theme.js";

const opts = { root: "X:/synthetic-u07/roaming", home: "X:/synthetic-u07/home" };
function fixture(override) {
  const files = new Map([
    ["settings.json", "{}"],
    ["preferences.json", JSON.stringify({ appearance: { theme: "midnight" } })],
  ]);
  if (override !== undefined) files.set("theme.json", typeof override === "string" ? override : JSON.stringify(override));
  const control = { denyWrite: false, denyRead: false };
  const key = (ref) => {
    assert.equal(ref.kind, "local-file");
    const name = ref.path.replaceAll("\\", "/").split("/").at(-1);
    assert.ok(["settings.json", "preferences.json", "theme.json", "theme.json.tmp"].includes(name));
    return name;
  };
  const missing = () => Object.assign(new Error("ENOENT: synthetic override absent"), { code: "ENOENT" });
  const sdk = {
    resources: {
      async stat(ref) { if (!files.has(key(ref))) throw missing(); return { isFile: true }; },
      async read(ref) {
        const file = key(ref);
        if (file === "theme.json" && control.denyRead) throw Object.assign(new Error("SYNTHETIC_OVERRIDE_READ_DENIED"), { code: "CAPABILITY_DENIED" });
        if (!files.has(file)) throw missing();
        return files.get(file);
      },
      async write(ref, body) {
        if (control.denyWrite) throw Object.assign(new Error("SYNTHETIC_OVERRIDE_WRITE_DENIED"), { code: "CAPABILITY_DENIED" });
        files.set(key(ref), body);
      },
      async rename(from, to) {
        const source = key(from);
        if (!files.has(source)) throw missing();
        files.set(key(to), files.get(source));
        files.delete(source);
      },
      async delete(ref) { if (!files.delete(key(ref))) throw missing(); },
    },
  };
  return { sdk, files, control };
}

// Mutation caught: reopening settings hides an override left by failed opt-out.
test("U04 status after rejected opt-out does not claim manual-skin success", async () => {
  const f = fixture({ theme: "midnight", source: "任务台" });
  f.sdk.resources.delete = async () => {
    throw Object.assign(new Error("SYNTHETIC_OVERRIDE_DELETE_DENIED"), { code: "CAPABILITY_DENIED" });
  };
  await sync(f.sdk, false, opts);
  const reopened = await status(f.sdk, false, opts);
  assert.equal(reopened.follow, false);
  assert.equal(reopened.active, false);
  assert.equal(f.files.has("theme.json"), true);
  assert.ok(reopened.error, "a surviving override needs a truthful warning after reopening settings");
});

// Mutation caught: active inferred from follow + installation + mapped skin alone.
test("U07 missing override cannot be reported as active follow", async () => {
  const f = fixture();
  const st = await status(f.sdk, true, opts);
  assert.equal(st.found, true);
  assert.equal(st.follow, true);
  assert.equal(st.skin, "midnight");
  assert.equal(st.active, false);
  assert.ok(st.error, "the enabled setting alone must not produce a success message");
});

test("U07 a fresh status after persistent write denial still reports ineffective follow", async () => {
  const f = fixture();
  f.control.denyWrite = true;
  const saved = await sync(f.sdk, true, opts);
  assert.equal(saved.active, false);
  assert.match(saved.error, /SYNTHETIC_OVERRIDE_WRITE_DENIED/);
  assert.equal(f.files.has("theme.json"), false);
  const reopened = await status(f.sdk, true, opts);
  assert.equal(reopened.follow, true);
  assert.equal(reopened.active, false);
  assert.ok(reopened.error);
});

test("U07 an existing but mismatched override is not active follow", async () => {
  const f = fixture({ theme: "coral", source: "任务台" });
  const st = await status(f.sdk, true, opts);
  assert.equal(st.active, false);
  assert.ok(st.error);
});

test("U07 invalid override JSON cannot be reported as active follow", async () => {
  const f = fixture("{malformed");
  const st = await status(f.sdk, true, opts);
  assert.equal(st.active, false);
  assert.ok(st.error);
});

test("U07 unreadable override reports the actual resource read error", async () => {
  const f = fixture({ theme: "midnight", source: "任务台" });
  f.control.denyRead = true;
  const st = await status(f.sdk, true, opts);
  assert.equal(st.active, false);
  assert.match(st.error ?? "", /SYNTHETIC_OVERRIDE_READ_DENIED/);
});

test("U07 matching override is active regardless of source display metadata", async () => {
  const f = fixture({ theme: "midnight", source: "synthetic external app" });
  const st = await status(f.sdk, true, opts);
  assert.equal(st.active, true);
  assert.equal(st.error, null);
});

test("U07 successful sync establishes a matching override for subsequent status", async () => {
  const f = fixture();
  const saved = await sync(f.sdk, true, opts);
  assert.equal(saved.active, true);
  assert.equal(saved.error, null);
  assert.deepEqual(JSON.parse(f.files.get("theme.json")), { theme: "midnight", source: "任务台" });
  assert.equal((await status(f.sdk, true, opts)).active, true);
});
