import assert from "node:assert/strict";
import test from "node:test";
import { createDriver } from "../../sp-hana-bridge/src/ui-automation/driver.mjs";
import { SELECTORS } from "../../sp-hana-bridge/src/ui-automation/selectors.mjs";
import { probeDocument, checkRequiredSelectors } from "../../sp-hana-bridge/src/ui-automation/probe.mjs";

function fakeDocument(found = []) {
  const nodes = new Map(found.map((selector) => [selector, {
    textContent: `text:${selector}`,
    click() { this.clicked = true; },
    value: "",
    dispatched: [],
    dispatchEvent(event) { this.dispatched.push(event.type); },
    focus() {},
  }]));
  return {
    querySelector: (selector) => nodes.get(selector) ?? null,
    dispatchEvent() {},
    nodes,
  };
}

test("driver supports find, click, fill, select, wait, read, menu and dialog", async () => {
  const doc = fakeDocument(["app-root"]);
  const driver = createDriver(doc);
  assert.equal(driver.find("app-root").textContent, "text:app-root");
  assert.equal(driver.find("missing"), null);
  assert.equal(driver.click("app-root"), true);
  assert.equal(doc.nodes.get("app-root").clicked, true);
  assert.equal(driver.click("missing"), false);
  assert.equal(driver.fill("missing", "x"), false);
  assert.equal(driver.select("missing", "x"), false);
  assert.equal(driver.readText("missing"), null);
  assert.equal((await driver.waitFor("app-root", 5))?.textContent, "text:app-root");
  assert.equal(await driver.waitFor("missing", 5), null);
  assert.equal(driver.openMenu("app-root"), true);
  assert.equal(driver.closeDialog(), true);
});

test("probe reports fallbacks, required groups and version support", () => {
  const doc = fakeDocument(["app-root", "focus-mode-overlay"]);
  const report = probeDocument(doc, "19.3.1", "zh-CN");
  assert.equal(report.appVersion, "19.3.1");
  assert.equal(report.language, "zh-CN");
  assert.equal(report.supported, true);
  assert.equal(report.selectors.length, Object.keys(SELECTORS).length);
  assert.ok(report.selectors.find((item) => item.id === "appRoot").found);
  assert.ok(report.selectors.find((item) => item.id === "focusOverlay").found);
  assert.ok(report.missing.includes("addTaskBar"));
  assert.deepEqual(report.missingGroups, []);
  assert.doesNotThrow(() => checkRequiredSelectors(report, ["core"]));
  const missingCore = probeDocument(fakeDocument([]), "19.3.1", null);
  assert.deepEqual(missingCore.missingGroups, ["core"]);
  assert.throws(() => checkRequiredSelectors(missingCore, ["core"]), (error) => error.code === "SP_UI_UNSUPPORTED" && error.selectorId === "appRoot");
});

test("probe tolerates a missing document and unknown version", () => {
  const report = probeDocument(null, null, null);
  assert.equal(report.appVersion, null);
  assert.equal(report.language, null);
  assert.equal(report.supported, false);
  assert.equal(report.selectors.every((item) => item.found === false), true);
  assert.deepEqual(report.missing, Object.keys(SELECTORS));
  assert.deepEqual(report.missingGroups, ["core"]);
});

test("selectors match the component names SP 19.3.1 actually declares", () => {
  // 这些名字逐个对着 resources/app.asar 里的 @Component({ selector }) 核对过；
  // 猜过的 "habits" / ".boards" 在真实 SP 里根本不存在，探测会永远报缺失。
  // 改动这里之前先去 asar 里确认，否则这个测试就只是把错误固化下来。
  assert.deepEqual(
    Object.fromEntries(Object.entries(SELECTORS).map(([id, item]) => [id, [item.selector, [...item.fallbacks]]])),
    {
      appRoot: ["app-root", []],
      focusOverlay: ["focus-mode-overlay", []],
      addTaskBar: ["add-task-bar", []],
      notesPanel: ["task-detail-panel", ["mat-sidenav"]],
      habitsPage: ["habit-page", ["habit-tracker"]],
      boardsPage: ["boards", ["board-panel"]],
    },
  );
  for (const item of Object.values(SELECTORS)) {
    assert.deepEqual(item.testedVersions, ["19.3.1"], item.selector);
    assert.equal(item.fallbacks.some((selector) => selector.startsWith(".")), false, `${item.selector} must not rely on a bare class`);
  }
});
