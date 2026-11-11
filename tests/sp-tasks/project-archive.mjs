import assert from "node:assert/strict";
import test from "node:test";
import { validateProjectArchiveCommand } from "../../sp-tasks/lib/project-archive-contract.js";

test("archive contract requires exact id and title", () => {
  assert.deepEqual(validateProjectArchiveCommand({ projectId: "p1", expectedTitle: "Alpha", archived: true }),
    { projectId: "p1", expectedTitle: "Alpha", archived: true });
  for (const args of [
    null, [], {},
    { projectId: "p1", expectedTitle: "Alpha" },
    { projectId: "p1", expectedTitle: "", archived: true },
    { projectId: "../p1", expectedTitle: "Alpha", archived: true },
    { projectId: "p1", expectedTitle: "Alpha", archived: "yes" },
  ]) assert.throws(() => validateProjectArchiveCommand(args), (error) => error.code === "SP_BAD_INPUT");
});
