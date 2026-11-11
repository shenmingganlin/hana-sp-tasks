import assert from "node:assert/strict";
import test from "node:test";
import { loadPluginSources, createPluginCode } from "../../sp-hana-bridge/scripts/build.mjs";

test("plugin bundle resolves every import and installs the companion", async () => {
  const code = createPluginCode(await loadPluginSources());
  assert.match(code, /installCompanion\(PluginAPI\)/);
  assert.doesNotMatch(code, /Unsupported bundled import/);
});
