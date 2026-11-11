// 实际 app.apply / agent/pre-step 的隔离回归：输出形式或历史主题不能触发任务查询。
// SDK 配置、网络、资源全部留在内存；不读取生产凭据、不连接本机 SP。
import assert from "node:assert/strict";
import test from "node:test";
import app from "../../sp-tasks/index.js";
import { localDay } from "../../sp-tasks/lib/date.js";
import { injectNotice } from "../../sp-tasks/lib/inject.js";
import { resetNoticeCache } from "../../sp-tasks/lib/notice.js";

globalThis.fetch = async () => { throw new Error("真实网络已被隔离测试禁用"); };

const receipt = () => ({ ready: Promise.resolve(), disposeAsync: async () => {} });
const textPart = (text) => Object.freeze({ type: "text", text });
const userMessage = (text) => ({ role: "user", content: [textPart(text)] });

async function setup() {
  resetNoticeCache();
  const tools = new Map();
  const hooks = new Map();
  const requests = [];
  const tasks = [{
    id: "fixture-task", title: "隔离夹具中的待办", isDone: false,
    projectId: "INBOX_PROJECT", dueDay: localDay(), tagIds: [], subTaskIds: [],
  }];
  const sdk = {
    dataDir: "notice-routing-memory-only",
    bus: { request: async () => { throw new Error("测试禁止访问宿主总线"); } },
    // 不提供 runtime 或持久化 storage，桥接保持不支持，不会启动或写入文件。
    storage: { global: {}, agent: () => ({}) },
    models: {}, media: {}, providers: {},
    logger: { info: async () => {}, warn: async () => {} },
    config: { getAll: async () => ({ baseUrl: "http://sp.invalid", accessToken: "fixture-only-token" }) },
    resources: { read: async () => { throw new Error("测试禁止读取本机资源或凭据"); } },
    tools: { register: (definition) => { tools.set(definition.name, definition); return receipt(); } },
    hooks: { onDecision: (name, handler) => { hooks.set(name, handler); return receipt(); } },
    routes: { register: () => receipt() },
    network: { fetch: async (rawUrl, init = {}) => {
      const url = new URL(rawUrl);
      assert.equal(url.origin, "http://sp.invalid");
      assert.equal(init.method ?? "GET", "GET", "本组只允许显式只读工具");
      assert.equal(init.headers.Authorization, "Bearer fixture-only-token");
      requests.push(url.pathname);
      const data = {
        "/tasks": tasks,
        "/projects": [{ id: "INBOX_PROJECT", title: "收件箱" }],
        "/tags": [],
        "/task-control/current": null,
        "/focus": null,
      };
      assert.ok(Object.hasOwn(data, url.pathname), `未声明的隔离请求：${url.pathname}`);
      return new Response(JSON.stringify({ ok: true, data: data[url.pathname] }), { status: 200 });
    } },
  };
  await app.apply(sdk);
  const preStep = hooks.get("agent/pre-step");
  assert.equal(typeof preStep, "function");
  return {
    requests, preStep,
    call: async (name, args = {}) => {
      const tool = tools.get(name);
      assert.ok(tool, `${name} 应已注册`);
      const reply = await tool.execute(args);
      return { ...JSON.parse(reply.content[0].text), isError: reply.isError === true };
    },
  };
}

async function assertHookLeavesAlone(fixture, messages) {
  const before = JSON.parse(JSON.stringify(messages));
  assert.equal(await fixture.preStep({ messages }), undefined, "没有真实归属旧摘要时无需改写消息");
  assert.deepEqual(messages, before, "用户与历史内容保持原样");
  assert.deepEqual(fixture.requests, [], "pre-step 不隐式读取任务、当前计时或其他 REST 数据");
}

for (const text of [
  "请用卡片总结今天的天气",
  "请总结这篇文章：本文介绍了暴雨形成过程。",
  "今天怎么样？",
  "请用卡片展示一下",
  "今天用卡片总结一下",
]) {
  test(`无关或未明确主题的请求不读取或注入待办：${text}`, async () => {
    const fixture = await setup();
    await assertHookLeavesAlone(fixture, [userMessage(text)]);
  });
}

test("历史任务主题不能把最新的天气卡片请求转成待办请求", async () => {
  const fixture = await setup();
  const messages = [
    userMessage("查看任务台今天的待办"),
    { role: "assistant", content: [textPart("今天有一件待办：隔离夹具中的待办。")] },
    userMessage("接下来用卡片总结今天的天气"),
  ];
  await assertHookLeavesAlone(fixture, messages);
});

test("显式任务请求也按需调用工具：hook 不隐式读取，overview 仍返回真实夹具任务", async () => {
  const fixture = await setup();
  // 即使此处 hook 仍有旧行为，也继续调用真实注册的工具，独立检查工具链没有被禁用。
  const hookResult = await fixture.preStep({ messages: [userMessage("请查看任务台今天的待办")] });
  const implicitRequests = [...fixture.requests];
  fixture.requests.length = 0;
  const result = await fixture.call("sp_tasks_overview");
  assert.equal(result.ok, true);
  assert.equal(result.isError, false);
  assert.equal(result.counts.today, 1);
  assert.equal(result.today[0].id, "fixture-task");
  assert.equal(result.today[0].title, "隔离夹具中的待办");
  assert.deepEqual([...fixture.requests].sort(), ["/tasks", "/projects", "/tags", "/task-control/current", "/focus"].sort());
  assert.equal(hookResult, undefined, "显式任务问题不依赖常驻摘要");
  assert.deepEqual(implicitRequests, [], "任务数据只能由实际工具调用读取");
});

test("用户自己输入的任务台前缀引用保全，不当成自动摘要删除", async () => {
  const fixture = await setup();
  const quote = textPart("[任务台] 今天 99 件。这是我写的引用，请解释这段话。");
  const messages = [{ role: "user", content: [quote] }];
  await assertHookLeavesAlone(fixture, messages);
  assert.equal(messages[0].content[0], quote);
});

test("纯图片请求保全，仍不能后台读取待办", async () => {
  const fixture = await setup();
  const image = Object.freeze({ type: "image", data: "opaque-fixture-only" });
  const messages = [{ role: "user", content: [image] }];
  await assertHookLeavesAlone(fixture, messages);
  assert.equal(messages[0].content[0], image);
});

test("序列化后归属未知的旧摘要优先保全，不能按任务台前缀猜测删除", async () => {
  const fixture = await setup();
  const owned = injectNotice([userMessage("请解释这句话")], "[任务台] 这是已经序列化的旧上下文。");
  const messages = JSON.parse(JSON.stringify(owned));
  await assertHookLeavesAlone(fixture, messages);
  assert.equal(messages[0].content[0].text, "[任务台] 这是已经序列化的旧上下文。");
});

test("用户改写过的注入对象已不具备可信归属，保全其新内容", async () => {
  const fixture = await setup();
  const messages = injectNotice([userMessage("请解释这句话")], "[任务台] 旧的自动状态。");
  messages[0].content[0].text = "[任务台] 这段后来被用户改写，不能删除。";
  await assertHookLeavesAlone(fixture, messages);
});

test("本模块创建且未改动的旧摘要会清理，用户引用和图片不受影响", async () => {
  const fixture = await setup();
  const quote = textPart("[任务台] 我自己写的引用");
  const image = Object.freeze({ type: "image", data: "opaque-fixture-only" });
  const original = { role: "user", content: [quote, image] };
  const messages = injectNotice([original], "[任务台] 今天 7 件，这是旧的自动摘要。");
  assert.equal(messages[0].content.length, 3, "夹具确实包含真实归属的注入 part");
  const result = await fixture.preStep({ messages });
  assert.deepEqual(result?.messages, [original]);
  assert.equal(result.messages[0].content[0], quote);
  assert.equal(result.messages[0].content[1], image);
  assert.deepEqual(fixture.requests, []);
  assert.equal(await fixture.preStep({ messages: result.messages }), undefined, "清理后再次运行是幂等的");
});

test("真实归属摘要留在历史轮次时也只清理摘要，不迁移到新的天气请求", async () => {
  const fixture = await setup();
  const earlierUser = userMessage("任务台今天有哪些待办？");
  const owned = injectNotice([earlierUser], "[任务台] 今天 3 件，这是旧的自动摘要。");
  const assistant = { role: "assistant", content: [textPart("上一轮回答。")] };
  const currentUser = userMessage("用卡片总结天气");
  const result = await fixture.preStep({ messages: [...owned, assistant, currentUser] });
  assert.deepEqual(result?.messages, [earlierUser, assistant, currentUser]);
  assert.equal(result.messages[2], currentUser);
  assert.deepEqual(fixture.requests, []);
});
