// Synthetic SDK/DOM boundaries; real index routes, bridge client, theme module and page script.
// All files/resources/runtime requests stay in memory. No SP, Electron or real user data.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { setImmediate as immediate } from "node:timers/promises";
import * as protocol from "../../sp-tasks/lib/bridge-protocol.js";
import { createBridgeSupervisor } from "../../sp-tasks/lib/bridge-supervisor.js";
import { safePluginError } from "../../sp-tasks/lib/bridge-plugin-errors.js";
import { createCommandExecutor } from "../../sp-hana-bridge/src/companion.mjs";

const root = new URL("../../sp-tasks/", import.meta.url);
const read = (name) => fs.readFileSync(new URL(name, root), "utf8");
const indexSource = read("index.js");
const imports = {};
for (const match of indexSource.matchAll(/^import (.*?) from "(.*?)";$/gm)) {
  const mod = await import(match[2].startsWith("node:") ? match[2] : new URL(match[2], root).href);
  if (match[1].startsWith("* as ")) imports[match[1].slice(5)] = mod;
  else for (const name of match[1].replace(/[{}]/g, "").split(",").map((s) => s.trim())) imports[name] = mod[name];
}
const exportless = (source) => source.replace(/^import .*;\r?\n/gm, "").replace(/\bexport /g, "");
const clone = (value) => structuredClone(value);
const normalize = (value) => value.replaceAll("\\", "/");
const home = "X:/synthetic/home", roaming = "X:/synthetic/roaming";
export const themeSettingsPath = roaming + "/SP 桌面卡片/settings.json";
export const response = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
export const deferred = () => { let resolve; const promise = new Promise((done) => { resolve = done; }); return { promise, resolve }; };
export const drain = async () => { for (let i = 0; i < 4; i++) await immediate(); };
const receipt = () => ({ ready: Promise.resolve(), disposeAsync: async () => {} });
const denial = () => Object.assign(new Error("Synthetic permission denied"), { code: "CAPABILITY_DENIED" });

export async function backend(options = {}) {
  const config = { baseUrl: "http://127.0.0.1:3876", accessToken: "synthetic-old-token", bridgeIsolated: false, followDesktopTheme: false, enableUiAutomation: false, ...options.config };
  const files = new Map([[themeSettingsPath, "{}"], [home + "/.hanako/user/preferences.json", JSON.stringify({ appearance: { theme: "midnight" } })]]);
  const store = new Map(), routes = new Map(), tools = new Map(), profiles = [], calls = [], commands = [], timers = [], commits = [], posts = [], runtimeEvents = [];
  const enteredStat = deferred(), releaseStat = deferred();
  let heldStat = false, denyDelete = false, holdStat = options.holdInitialThemeStat === true, connected = options.connected === true;
  if (options.enabled) store.set("sp-bridge-v1", { protocol: 1, enabled: true, controlToken: "c".repeat(43), pluginToken: "p".repeat(43) });
  let live = options.enabled && !options.runtimeError ? { runtimeId: "synthetic-runtime", profile: config.bridgeIsolated ? "local-machine" : "native", state: "ready", service: { id: "sp-bridge", state: "ready", port: 3877 } } : null;
  let runtimeSequence = 0;
  const companionApi = { cfg: { appVersion: "19.3.1" }, getAppState: async () => ({ globalConfig: { localization: { lng: "zh-CN" } } }) };
  let execute = createCommandExecutor(companionApi);
  const schedule = (fn, ms) => { const timer = { fn, ms, unref() {} }; timers.push(timer); return timer; };
  const sdk = {
    dataDir: "X:/synthetic/bridge-data", bus: { request: async () => { throw new Error("No host bus access"); } }, models: {}, media: {}, providers: {},
    config: { getAll: async () => clone(options.readConfig ? await options.readConfig(config) : config), set: async (key, value) => {
      if (options.failConfig?.(key, value, config) || options.denyRollback && key === "bridgeIsolated" && value === false) throw denial();
      if (options.beforeConfigSet) await options.beforeConfigSet(key, value);
      config[key] = value;
      commits.push({ key, value });
      if (options.afterConfigSet) await options.afterConfigSet(key, value);
      if (options.failConfigAfterWrite && key === "bridgeIsolated" && value === true) throw denial();
    } },
    storage: { global: { get: async (key) => clone(store.get(key) ?? null), set: async (key, value) => { store.set(key, clone(value)); } }, agent: () => ({}) },
    resources: {
      async stat(resource) {
        const name = normalize(resource.path);
        if (holdStat && !heldStat && name === themeSettingsPath) { heldStat = true; enteredStat.resolve(); await releaseStat.promise; }
        if (!files.has(name)) throw new Error("ENOENT synthetic");
        return {};
      },
      async read(resource) {
        const name = normalize(resource.path);
        if (name.endsWith("/manifest.json")) return JSON.stringify({ version: "0.16.0" });
        if (name.endsWith("/Preferences")) return "{}";
        if (!files.has(name)) throw new Error("ENOENT synthetic");
        return files.get(name);
      },
      async write(resource, text) { files.set(normalize(resource.path), text); },
      async rename(from, to) { const name = normalize(from.path); if (!files.has(name)) throw new Error("ENOENT synthetic"); files.set(normalize(to.path), files.get(name)); files.delete(name); },
      async delete(resource) { if (denyDelete) throw denial(); files.delete(normalize(resource.path)); },
    },
    logger: { info: async () => {}, warn: async () => {} },
    tools: { register: (definition) => { tools.set(definition.name, definition); return receipt(); } },
    hooks: { onDecision: () => receipt() },
    routes: { register: (register) => { register({ get: (route, handler) => routes.set("GET " + route, handler), post: (route, handler) => routes.set("POST " + route, handler) }); return receipt(); } },
    network: { fetch: async (url) => options.authFail
      ? response({ ok: false, error: { code: "UNAUTHORIZED", message: "Synthetic unauthorized" } }, 401)
      : response({ ok: true, data: url.endsWith("/health") ? { server: "up", rendererReady: true } : [] }) },
    runtime: {
      list: async () => live ? [clone(live)] : [], get: async () => clone(live),
      stop: async (id) => {
        if (options.denyStop) throw new Error("Synthetic stop failure");
        assert.equal(id, live?.runtimeId);
        const stopping = live;
        runtimeEvents.push({ type: "stop", id, profile: stopping.profile });
        if (options.deferRuntimeStop) {
          stopping.state = "stopping";
          stopping.service.state = "unavailable";
          options.deferRuntimeStop({ runtime: clone(stopping), finish() {
            stopping.state = "exited";
            runtimeEvents.push({ type: "exit", id, profile: stopping.profile });
            if (live === stopping) live = null;
          } });
          return clone(stopping);
        }
        live = null;
      },
      start: async (input) => {
        assert.ok(!live || !["starting", "ready", "stopping"].includes(live.state), "Do not overlap bridge runtimes");
        profiles.push(input.profile);
        const failure = options.runtimeError?.();
        if (failure) throw failure;
        if (options.denyStart?.(input.profile, profiles) || options.denyLocal && input.profile === "local-machine") throw Object.assign(new Error("Synthetic start denied"), { code: "APP_RUNTIME_LOCAL_MACHINE_DENIED" });
        live = { runtimeId: `synthetic-runtime-${++runtimeSequence}`, profile: input.profile, state: options.slowLocal && input.profile === "local-machine" ? "starting" : "ready",
          startedAt: new Date().toISOString(), service: { id: "sp-bridge", state: options.slowLocal && input.profile === "local-machine" ? "pending" : "ready", port: 3877 } };
        runtimeEvents.push({ type: "start", id: live.runtimeId, profile: input.profile });
        return clone(live);
      },
      fetch: async (id, route, init) => {
        if (route === "/internal/status") return response({ ok: true, data: { protocol: 1, connected, accepting: true, pluginVersion: connected ? "0.8.0" : null, lastSeen: connected ? Date.now() : null } });
        if (route === "/internal/disable") return response({ ok: true, data: { disabled: true } });
        const command = JSON.parse(init.body);
        commands.push({ op: command.op, args: clone(command.args) });
        if (command.op.startsWith("ui.") && options.realExecutor) return response(await execute(command.op, command.args));
        if (command.op === "ui.configure") return response({ ok: true, data: { enabled: command.args.enabled } });
        if (command.op === "ui.probe") return options.probeDisabled
          ? response({ ok: false, error: { code: "SP_UI_DISABLED", message: "Synthetic disabled" } })
          : response({ ok: true, data: { appVersion: "19.3.1", language: "zh-CN", supported: true, selectors: [{ id: "appRoot", selector: "app-root", fallbacks: [], required: true, testedVersions: ["19.3.1"], group: "core", found: true, usedSelector: "app-root" }], missing: [], missingGroups: [] } });
        if (command.op === "preferences.list") return command.args.section === "appFeatures"
          ? response({ ok: false, error: { code: "SP_PREFERENCES_UNSUPPORTED", message: "SP19 fixture has no appFeatures" } })
          : response({ ok: true, data: {} });
        throw new Error("Unexpected synthetic command " + command.op);
      },
    },
  };
  const themeContext = vm.createContext({ path, Buffer, homedir: () => home, roamingRoots: () => [roaming], process: { platform: "win32" }, setTimeout: schedule, setInterval: schedule });
  vm.runInContext(exportless(read("lib/desktop-theme.js")) + "\nglobalThis.exports={status,sync,setFollow,startDesktopFollow};", themeContext);
  const memoryFs = new Map();
  const bridgeContext = vm.createContext({ path, Buffer, randomBytes, createBridgeSupervisor, safePluginError, ...protocol, setTimeout: options.readyTimeoutMs ? setTimeout : schedule,
    mkdir: async () => {}, readFile: async (name) => { if (!memoryFs.has(name)) throw new Error("ENOENT synthetic"); return memoryFs.get(name); },
    writeFile: async (name, text) => { memoryFs.set(name, text); }, rename: async (from, to) => { memoryFs.set(to, memoryFs.get(from)); memoryFs.delete(from); }, unlink: async (name) => { memoryFs.delete(name); },
  });
  vm.runInContext(exportless(read("lib/bridge-client.js")) + "\nglobalThis.create=createBridgeClient;", bridgeContext);
  const context = vm.createContext({ ...imports, createBridgeClient: (host, config) => bridgeContext.create(host, { ...config,
    ...(options.readyTimeoutMs ? { readyTimeoutMs: options.readyTimeoutMs } : {}) }), desktopTheme: themeContext.exports, URL, Buffer, console });
  const code = indexSource.replace(/^import .*;\r?\n/gm, "").replace("export const name", "const name").replace("export default defineApp", "globalThis.app=defineApp").replaceAll("import.meta.url", JSON.stringify(new URL("index.js", root).href));
  vm.runInContext(code, context, { filename: fileURLToPath(new URL("index.js", root)) });
  await context.app.apply(sdk);
  await drain();
  async function fetchRoute(route, init) {
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(init.body) : undefined;
    calls.push({ route, method, body });
    if (method === "POST") posts.push({ path: route, body });
    const handler = routes.get(method + " " + route);
    assert.ok(handler, "Registered route " + route);
    return handler({ req: { json: async () => JSON.parse(init.body) }, json: response });
  }
  const callTool = async (name, args = {}) => { const result = await tools.get(name).execute(args); return JSON.parse(result.content[0].text); };
  return { config, files, calls, commands, profiles, timers, commits, posts, runtimeEvents, fetch: fetchRoute, current: () => clone(live),
    statEntered: enteredStat.promise, holdInitialStat: () => { holdStat = true; }, releaseStat: () => releaseStat.resolve(), denyDelete: (value) => { denyDelete = value; },
    setConnected: (value) => { connected = value; },
    markReady: () => { if (live) { live.state = "ready"; live.service.state = "ready"; } },
    reloadPlugin: () => { execute = createCommandExecutor(companionApi); },
    call: callTool, callTool,
  };
}

class Element {
  constructor(tag = "div") { this.tagName = tag.toUpperCase(); this.children = []; this.dataset = {}; this.attributes = {}; this.listeners = {}; this.hidden = false; this.disabled = false; this.checked = false; this.value = ""; this.text = ""; }
  set textContent(value) { this.text = String(value); this.children = []; }
  get textContent() { return this.text + this.children.map((node) => node.textContent).join(""); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.text = ""; this.children = nodes; }
  setAttribute(key, value) { this.attributes[key] = value; if (key === "aria-busy" && value === "false") { for (const resolve of this.idleWaiters ?? []) resolve(); this.idleWaiters = []; } }
  addEventListener(key, callback) { this.listeners[key] = callback; }
  focus() {} select() {}
}

/** First paint: give the page a short window to show what it already has. */
export const firstPaint = (backend, transport = backend.fetch, options = {}) =>
  page(backend, transport, { ...options, paintDeadline: Date.now() + 1500 });
export async function page(backend, transport = backend.fetch, { signalApi = AbortSignal, paintDeadline } = {}) {
  const elements = new Map(), timers = [], events = new Map(), cardOpens = [], documentEvents = new Map();
  for (const match of read("ui/settings.html").matchAll(/<([\w-]+)\b([^>]*\bid="([^"]+)"[^>]*)>/g)) {
    const element = new Element(match[1]); element.id = match[3];
    for (const key of ["hidden", "disabled", "checked"]) element[key] = new RegExp("(?:^|\\s)" + key + "(?:\\s|$)").test(match[2]);
    elements.set(element.id, element);
  }
  const document = { hidden: false, getElementById: (id) => elements.get(id), createElement: (tag) => new Element(tag),
    addEventListener: (event, fn) => { const list = documentEvents.get(event) ?? []; list.push(fn); documentEvents.set(event, list); } };
  const context = vm.createContext({ document,
    AbortSignal: signalApi, setTimeout: (fn, ms) => { const timer = { fn, ms, cancelled: false }; timers.push(timer); return timer; }, clearTimeout: (timer) => { timer.cancelled = true; },
    addEventListener: (event, fn) => { const list = events.get(event) ?? []; list.push(fn); events.set(event, list); },
    createHanaAppUiSdk: () => ({ ready: async () => {}, api: { fetch: transport }, clipboard: { writeText: async () => ({ written: true }) }, cards: { open: async (id) => { cardOpens.push(id); return { opened: true }; } } }),
  });
  vm.runInContext(read("ui/assets/settings.js").replace(/^import .*;\r?\n/, ""), context, { filename: fileURLToPath(new URL("ui/assets/settings.js", root)) });
  const get = (id) => elements.get(id);
  const settle = async () => {
    await Promise.all(["verdict", "bridge-setup"].map((id) => {
      const element = get(id);
      if (element.attributes["aria-busy"] !== "true") return undefined;
      return new Promise((resolve) => { (element.idleWaiters ??= []).push(resolve); });
    }));
    await drain();
  };
  if (paintDeadline) {
    let timer;
    const guard = new Promise((resolve) => { timer = setTimeout(resolve, Math.max(0, paintDeadline - Date.now())); });
    try { await Promise.race([settle(), guard]); } finally { clearTimeout(timer); }
    await drain();
  } else await settle();
  return { get, timers, cardOpens, settle,
    tick: async () => { const timer = timers.findLast((item) => !item.cancelled); assert.ok(timer, "Active automatic retry"); assert.ok([3000, 10000].includes(timer.ms), "Bounded foreground status heartbeat"); timer.cancelled = true; await timer.fn(); await settle(); },
    change: async (id, value) => { const element = get(id); assert.equal(element.disabled, false, "Cannot change disabled " + id); element.checked = value; element.value = id === "bridge-isolated" ? (value ? "local-machine" : "native") : value; await element.listeners.change({ target: element }); await settle(); },
    click: async (id) => { const element = get(id); assert.equal(element.disabled, false, "Cannot click disabled " + id); await element.listeners.click(); await settle(); },
    bridgeAction: (action) => vm.runInContext(`bridgeAction(${JSON.stringify(action)})`, context),
    badge: () => get("bridge-capabilities").children.find((row) => row.children[0].textContent === "实验性界面自动化")?.children[1].textContent,
    hide: () => (events.get("pagehide") ?? []).forEach((fn) => fn()),
    visibility: async (hidden) => { document.hidden = hidden; for (const fn of documentEvents.get("visibilitychange") ?? []) fn(); await drain(); },
  };
}
