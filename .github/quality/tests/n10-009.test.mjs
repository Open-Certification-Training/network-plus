import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, readdir } from "node:fs/promises";
import { basename } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = new URL("../../../N10-009/", import.meta.url);
const read = async (file) =>
  JSON.parse(await readFile(new URL(file, root), "utf8"));
const exam = await read("en/exam.json");
const { terms } = await read("en/glossary.json");
const official = terms.filter((term) => term.officialAcronym);
const pdf = fileURLToPath(
  new URL("../.local-sources/" + basename(exam.source.file), root),
);
const objectives = exam.domains.flatMap((domain) => domain.objectives);

test("N10-009 v4.0 includes all 25 objectives and a scope for each", async () => {
  assert.equal(exam.code, "N10-009");
  assert.equal(exam.language, "en");
  assert.equal(exam.objectivesVersion, "4.0");
  assert.equal(
    exam.source.sha256,
    "f504a9367d1dafbb7ad9830907a5f65bcb63071c52e0a44a114899c781d6a322",
  );
  assert.deepEqual(
    exam.domains.map((d) => d.weight),
    [23, 20, 19, 14, 24],
  );
  const counts = [8, 4, 5, 3, 5];
  for (const [i, domain] of exam.domains.entries()) {
    assert.equal(domain.id, `${i + 1}.0`);
    assert.deepEqual(
      domain.objectives.map((o) => o.id),
      Array.from({ length: counts[i] }, (_, j) => `${i + 1}.${j + 1}`),
    );
  }
  const files = await readdir(new URL("en/", root), { recursive: true });
  const scopes = await Promise.all(
    files
      .filter((f) => basename(f) === "scope.json")
      .map((f) => read("en/" + f)),
  );
  assert.deepEqual(
    scopes.map((s) => s.objective).sort(),
    objectives.map((o) => o.id).sort(),
  );
  for (const o of objectives) {
    assert.ok(o.sourcePage >= 4 && o.sourcePage <= 15, o.id);
    assert.equal(
      o.scenarioBased,
      o.statement.startsWith("Given a scenario, "),
      o.id,
    );
    const task = o.statement.replace(/^Given a scenario, /, "").toLowerCase();
    assert.ok(task.startsWith(o.action + " "), o.id);
  }
});

test("N10-009 keeps all 162 official acronyms distinct from additional meanings", () => {
  assert.equal(official.length, 162);
  assert.equal(new Set(official.map((t) => t.abbreviation)).size, 162);
  for (const term of official) {
    assert.ok(term.description?.trim(), term.id);
    assert.ok([16, 17].includes(term.sourcePage), term.id);
  }
  const byId = new Map(terms.map((t) => [t.id, t]));
  assert.equal(byId.get("stp").name, "Spanning Tree Protocol");
  assert.equal(byId.get("stp").officialAcronym, false);
  assert.equal(byId.get("stp-cable").name, "Shielded Twisted Pair");
  assert.equal(byId.get("stp-cable").officialAcronym, true);
  assert.ok(
    official
      .find((t) => t.abbreviation === "TACAS+")
      .aliases.includes("TACACS+"),
  );
});

test("N10-009 lab resources stay separate from the exam objectives", async () => {
  const { sourcePage, categories } = await read("en/equipment.json");
  assert.equal(sourcePage, 18);
  assert.deepEqual(
    categories.map((c) => c.items.length),
    [7, 6, 5, 4, 15, 5],
  );
});

// Layout mode preserves the numbers beside the objectives. Raw mode reads
// down each column of the two-page acronym table, including wrapped names.
test("N10-009 objective wording and acronym expansions match their PDF pages", async (t) => {
  let source;
  try {
    source = await readFile(pdf);
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return t.skip("Place your source PDF in .local-sources for comparison");
  }
  assert.equal(
    createHash("sha256").update(source).digest("hex"),
    exam.source.sha256,
  );
  function pages(mode) {
    const text = execFileSync("pdftotext", ["-q", mode, pdf, "-"], {
      encoding: "utf8",
    });
    return text.split("\f").map((page) => page.replace(/\s+/g, " ").trim());
  }
  let layout;
  try {
    layout = pages("-layout");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return t.skip("Install Poppler for the direct PDF comparison");
  }
  for (const { id, title, weight } of exam.domains) {
    assert.ok(layout[2].includes(`${id} ${title} ${weight}%`), id);
  }
  for (const { id, statement, sourcePage } of objectives) {
    assert.ok(
      layout[sourcePage - 1].includes(`${id} ${statement}`),
      `Objective ${id}, page ${sourcePage}`,
    );
  }
  const raw = pages("-raw");
  for (const page of [16, 17]) {
    const rows = raw[page - 1]
      .split("Acronym Spelled Out")
      .slice(1)
      .map((c) => c.trim())
      .join(" ");
    const expected = official
      .filter((t) => t.sourcePage === page)
      .map((t) => `${t.abbreviation} ${t.name}`)
      .join(" ");
    assert.equal(expected, rows, `Acronym table on page ${page}`);
  }
});
