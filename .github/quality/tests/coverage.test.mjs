import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, globSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

const root = fileURLToPath(new URL("../../../N10-009/en/", import.meta.url));
const read = (path) => JSON.parse(readFileSync(join(root, path), "utf8"));

test("the English pilot supports the five-item practice threshold", () => {
  const expected = new Set(
    read("exam.json").domains.flatMap((d) => d.objectives.map((o) => o.id)),
  );
  const stems = new Set();
  for (const scope of globSync("*/*/scope.json", { cwd: root })) {
    const { objective } = read(scope);
    assert.ok(expected.delete(objective), scope);
    const files = globSync(scope.replace("scope.json", "*.json"), {
      cwd: root,
    });
    const questions = files.filter((file) => file !== scope).flatMap(read);
    assert.ok(
      questions.length >= 5,
      `${objective} needs at least five questions`,
    );
    for (const item of questions) {
      const key = item.questionText.toLowerCase().replace(/[^a-z0-9]/g, "");
      assert.ok(!stems.has(key), item.id);
      stems.add(key);
    }
  }
  assert.deepEqual([...expected], []);
});
