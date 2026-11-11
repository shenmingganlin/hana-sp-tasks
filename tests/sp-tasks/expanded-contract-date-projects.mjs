import assert from "node:assert/strict";
import test from "node:test";
import { registerStructureTools } from "../../sp-tasks/lib/structure-tools.js";
import { validateProjectArchiveCommand } from "../../sp-tasks/lib/project-archive-contract.js";
import { createCommandExecutor } from "../../sp-hana-bridge/src/companion.mjs";

globalThis.fetch = async () => { throw new Error("Live network forbidden"); };

async function fixture(title, archived) {
  const project = { id: "synthetic-project", title, isArchived: archived };
  const writes = [];
  const executor = createCommandExecutor({
    getAppState: async () => ({ projects: { [project.id]: structuredClone(project) } }),
    updateProject: async (id, patch) => {
      assert.equal(id, project.id);
      writes.push(structuredClone(patch));
      Object.assign(project, patch);
    },
  });
  const tools = new Map();
  await registerStructureTools({ tools: { register: async (tool) => tools.set(tool.name, tool) } }, {
    bridge: {
      status: async () => ({ enabled: true, running: true, connected: true, protocol: 1, pluginVersion: "0.8.0" }),
      execute: async (op, args) => {
        const result = await executor(op, args);
        if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code, outcomeUnknown: result.outcomeUnknown === true });
        return result.data;
      },
    },
    guard: (work) => work,
    ok: (result) => ({ ok: true, ...result }),
  });
  return { project, writes, run: (action, expectedTitle) => tools.get("sp_tasks_projects").execute({ action, projectId: project.id, expectedTitle }) };
}

for (const archived of [true, false]) {
  const action = archived ? "archive" : "restore";
  // Normalizing the confirmation in either contract or tool entry would reject the current full title.
  test(`T04 ${action} contract retains the exact whitespace-bearing confirmation`, () => {
    assert.deepEqual(validateProjectArchiveCommand({ projectId: "p", expectedTitle: " Work ", archived }),
      { projectId: "p", expectedTitle: " Work ", archived });
  });

  test(`T04 ${action} accepts the exact current whitespace-bearing title`, async () => {
    const f = await fixture(" Work ", !archived);
    const result = await f.run(action, " Work ");
    assert.equal(result.ok, true);
    assert.equal(result.project.title, " Work ");
    assert.equal(f.project.isArchived, archived);
    assert.deepEqual(f.writes, [{ isArchived: archived }]);
  });

  // A title changed only by whitespace is still a changed confirmation, not permission to write.
  test(`T04 ${action} rejects a stale whitespace-bearing title before writing`, async () => {
    const f = await fixture("Work", !archived);
    await assert.rejects(f.run(action, " Work "), (error) => error.code === "SP_CONFIRMATION_STALE" && error.outcomeUnknown !== true);
    assert.equal(f.project.isArchived, !archived);
    assert.deepEqual(f.writes, []);
  });

  test(`T04 ${action} still rejects empty and control-character confirmations before writing`, async () => {
    const f = await fixture("Work", !archived);
    for (const title of ["", "   ", "Work\n"]) {
      await assert.rejects(f.run(action, title), (error) => error.code === "SP_BAD_INPUT");
    }
    assert.equal(f.project.isArchived, !archived);
    assert.deepEqual(f.writes, []);
  });
}
