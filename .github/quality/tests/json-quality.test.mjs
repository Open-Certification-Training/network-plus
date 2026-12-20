import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkRepository } from "../scripts/json-quality.mjs";

const schema = await readFile(
  new URL("../../../schema.json", import.meta.url),
  "utf8",
);
const questionFile = "Sample Exam/en/1-Domain/1-Objective/network devices.json";
const configFile = ".github/quality/package.json";
const secondId = "33165f33-119d-40bd-95c3-409ccbb64dfa";
const validQuestion = {
  id: "59ea4f60-ce3a-4991-b47a-8647834d6643",
  questionText: "Which options are network devices? Select all that apply.",
  answerOptions: ["Router", "Switch", "Spreadsheet"],
  correctAnswers: [0, 1],
};

async function fixture(t, question = validQuestion) {
  const root = await mkdtemp(path.join(os.tmpdir(), "question-quality-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  execFileSync("git", ["init", "--quiet"], { cwd: root });
  await mkdir(path.join(root, path.dirname(questionFile)), { recursive: true });
  await mkdir(path.join(root, path.dirname(configFile)), { recursive: true });
  await writeFile(path.join(root, "schema.json"), schema);
  await writeFile(path.join(root, ".gitignore"), "node_modules/\n");
  await writeFile(
    path.join(root, configFile),
    JSON.stringify({
      questionDirectories: ["Sample Exam"],
    }),
  );
  await writeFile(path.join(root, questionFile), JSON.stringify([question]));
  return root;
}

test("accepts a one-question topic with multiple correct answers and omitted optional fields", async (t) => {
  const result = await checkRepository(await fixture(t), "validate");
  assert.deepEqual(result.errors, []);
  assert.equal(result.count, 2);
});

const language = "Sample Exam/en";
const objective = path.dirname(questionFile);
const outlineFiles = {
  exam: `${language}/exam.json`,
  glossary: `${language}/glossary.json`,
  scope: `${objective}/scope.json`,
};
const outline = {
  exam: {
    id: "sample-exam",
    provider: "Example",
    title: "Sample",
    code: "S-1",
    domains: [
      {
        id: "1",
        title: "Domain",
        weight: 100,
        objectives: [{ id: "1", title: "Objective" }],
      },
    ],
  },
  glossary: {
    terms: [{ id: "lan", name: "Local Area Network", abbreviation: "LAN" }],
  },
  scope: {
    objective: "1",
    topics: [
      {
        id: "devices",
        title: "Devices",
        outcomes: ["Identify a network device."],
      },
    ],
  },
};
const taggedQuestion = { ...validQuestion, topics: ["devices"] };

// Pass a replacement document per kind, or null to leave that file out.
async function outlineFixture(t, changes = {}) {
  const root = await fixture(t, taggedQuestion);
  await mkdir(path.join(root, "schemas"));
  for (const name of Object.keys(outline)) {
    const file = `schemas/${name}.schema.json`;
    await writeFile(
      path.join(root, file),
      await readFile(new URL(`../../../${file}`, import.meta.url)),
    );
  }
  for (const [name, file] of Object.entries(outlineFiles)) {
    const data = name in changes ? changes[name] : outline[name];
    if (data !== null)
      await writeFile(path.join(root, file), JSON.stringify(data));
  }
  return root;
}

test("validates the exam outline, glossary, and scope at their reserved paths", async (t) => {
  const result = await checkRepository(await outlineFixture(t), "validate");
  assert.deepEqual(result.errors, []);
  assert.equal(result.count, 8);
});

const [domain] = outline.exam.domains;
const [topic] = outline.scope.topics;
const [term] = outline.glossary.terms;
for (const [name, changes, expected] of [
  [
    "a scope numbered for a different objective",
    { scope: { ...outline.scope, objective: "2" } },
    /scope\.json:\/objective: expected "1" to match the folder name/,
  ],
  [
    "repeated topic ids",
    { scope: { ...outline.scope, topics: [topic, topic] } },
    /scope\.json:\/topics\/1\/id: duplicate id "devices"/,
  ],
  [
    "a topic without outcomes",
    { scope: { ...outline.scope, topics: [{ ...topic, outcomes: [] }] } },
    /scope\.json:\/topics\/0\/outcomes: must NOT have fewer than 1 items/,
  ],
  [
    "a Schema.org scope",
    {
      scope: {
        "@context": "https://schema.org",
        "@type": "LearningResource",
        hasPart: [{ "@type": "LearningResource", name: "Devices" }],
      },
    },
    /scope\.json:\/: must have required property 'objective'/,
  ],
  [
    "a question array stored as scope.json",
    { scope: [validQuestion] },
    /scope\.json:\/: must be object/,
  ],
  [
    "repeated glossary ids",
    { glossary: { terms: [term, term] } },
    /glossary\.json:\/terms\/1\/id: duplicate id "lan"/,
  ],
  [
    "an objective folder the exam outline does not list",
    {
      exam: {
        ...outline.exam,
        domains: [{ ...domain, objectives: [{ id: "2", title: "Other" }] }],
      },
    },
    /^Sample Exam\/en\/1-Domain\/1-Objective: Sample Exam\/en\/exam\.json has no objective 1 in domain 1$/,
  ],
  [
    "repeated objective ids",
    {
      exam: {
        ...outline.exam,
        domains: [
          { ...domain, weight: 50 },
          { ...domain, id: "2", weight: 50 },
        ],
      },
    },
    /exam\.json:\/domains\/1\/objectives\/0\/id: duplicate id "1"/,
  ],
  [
    "domain weights that do not total 100",
    { exam: { ...outline.exam, domains: [{ ...domain, weight: 90 }] } },
    /exam\.json:\/domains: every domain needs a weight and the weights must total 100/,
  ],
  [
    "weights on only some domains",
    {
      exam: {
        ...outline.exam,
        domains: [
          domain,
          {
            id: "2",
            title: "Other",
            objectives: [{ id: "3", title: "Three" }],
          },
        ],
      },
    },
    /exam\.json:\/domains: every domain needs a weight and the weights must total 100/,
  ],
]) {
  test(`rejects ${name}`, async (t) => {
    const root = await outlineFixture(t, changes);
    const { errors } = await checkRepository(root, "validate");
    assert.ok(
      errors.some((error) => expected.test(error)),
      errors.join("\n"),
    );
  });
}

test("accepts an exam outline without weights", async (t) => {
  const root = await outlineFixture(t, {
    exam: { ...outline.exam, domains: [{ ...domain, weight: undefined }] },
  });
  assert.deepEqual((await checkRepository(root, "validate")).errors, []);
});

test("checks term references against the glossary for this language", async (t) => {
  const scope = { ...outline.scope, topics: [{ ...topic, terms: ["lan"] }] };
  const root = await outlineFixture(t, { scope });
  assert.deepEqual((await checkRepository(root, "validate")).errors, []);
  scope.topics[0].terms.push("missing");
  await writeFile(path.join(root, outlineFiles.scope), JSON.stringify(scope));
  assert.deepEqual((await checkRepository(root, "validate")).errors, [
    `${outlineFiles.scope}:/topics/0/terms/1: unknown term "missing"`,
  ]);
  await rm(path.join(root, outlineFiles.glossary));
  assert.deepEqual((await checkRepository(root, "validate")).errors, [
    `${outlineFiles.scope}: missing ${outlineFiles.glossary}`,
  ]);
});

test("rejects duplicate official acronyms even under different IDs", async (t) => {
  const original = { ...term, officialAcronym: true, sourcePage: 16 };
  const glossary = { terms: [original, { ...original, id: "another" }] };
  const root = await outlineFixture(t, { glossary });
  assert.deepEqual((await checkRepository(root, "validate")).errors, [
    `${outlineFiles.glossary}:/terms/1/abbreviation: duplicate official acronym "LAN"`,
  ]);
});

test("requires an abbreviation and source page only for official acronyms", async (t) => {
  const bare = { id: "lan", name: "Local Area Network" };
  const root = await outlineFixture(t, {
    glossary: { terms: [{ ...bare, officialAcronym: false }] },
  });
  assert.deepEqual((await checkRepository(root, "validate")).errors, []);
  await writeFile(
    path.join(root, outlineFiles.glossary),
    JSON.stringify({ terms: [{ ...bare, officialAcronym: true }] }),
  );
  const { errors } = await checkRepository(root, "validate");
  for (const property of ["abbreviation", "sourcePage"])
    assert.ok(
      errors.includes(
        `${outlineFiles.glossary}:/terms/0: must have required property '${property}'`,
      ),
      errors.join("\n"),
    );
});

test("checks question topics against the objective's scope", async (t) => {
  const root = await outlineFixture(t);
  await writeFile(
    path.join(root, questionFile),
    JSON.stringify([
      taggedQuestion,
      { ...validQuestion, id: secondId, topics: ["cables"] },
    ]),
  );
  assert.deepEqual((await checkRepository(root, "validate")).errors, [
    `${questionFile}:/1/topics/0: unknown topic "cables"`,
  ]);
  await rm(path.join(root, outlineFiles.scope));
  assert.deepEqual((await checkRepository(root, "validate")).errors, [
    `${questionFile}: missing ${outlineFiles.scope}`,
  ]);
});

test("checks secondary objectives against the exam's objectives", async (t) => {
  const exam = {
    ...outline.exam,
    domains: [
      {
        ...domain,
        objectives: [...domain.objectives, { id: "2", title: "Other" }],
      },
    ],
  };
  const root = await outlineFixture(t, { exam });
  const write = (questions) =>
    writeFile(path.join(root, questionFile), JSON.stringify(questions));
  await write([{ ...taggedQuestion, secondaryObjectives: ["2"] }]);
  assert.deepEqual((await checkRepository(root, "validate")).errors, []);
  await write([
    taggedQuestion,
    { ...taggedQuestion, id: secondId, secondaryObjectives: ["1", "9"] },
  ]);
  assert.deepEqual((await checkRepository(root, "validate")).errors, [
    `${questionFile}:/1/secondaryObjectives/0: "1" is already the primary objective`,
    `${questionFile}:/1/secondaryObjectives/1: unknown objective "9"`,
  ]);
});

test("without exam.json, secondary objectives must name an objective folder", async (t) => {
  const root = await fixture(t, {
    ...validQuestion,
    secondaryObjectives: ["2"],
  });
  assert.deepEqual((await checkRepository(root, "validate")).errors, [
    `${questionFile}:/0/secondaryObjectives/0: unknown objective "2"`,
  ]);
  const other = "Sample Exam/en/1-Domain/2-Other/cables.json";
  await mkdir(path.dirname(path.join(root, other)), { recursive: true });
  await writeFile(
    path.join(root, other),
    JSON.stringify([{ ...validQuestion, id: secondId }]),
  );
  assert.deepEqual((await checkRepository(root, "validate")).errors, []);
});

test("reserved files need their schema and do not count as question topics", async (t) => {
  const root = await outlineFixture(t);
  await rm(path.join(root, questionFile));
  assert.deepEqual((await checkRepository(root, "validate")).errors, [
    "Sample Exam: no valid JSON topic files found",
  ]);
  await rm(path.join(root, "schemas/scope.schema.json"));
  assert.ok(
    (await checkRepository(root, "validate")).errors.includes(
      `${outlineFiles.scope}: missing schemas/scope.schema.json`,
    ),
  );
});

test("accepts multiple question types together in one topic", async (t) => {
  const root = await fixture(t);
  const questions = [
    validQuestion,
    {
      id: secondId,
      questionType: "true-false",
      questionText: "A router can connect IP networks.",
      answerOptions: ["True", "False"],
      correctAnswers: 0,
    },
  ];
  await writeFile(path.join(root, questionFile), JSON.stringify(questions));
  assert.deepEqual((await checkRepository(root, "validate")).errors, []);
});

for (const [name, data] of [
  ["an empty topic", []],
  ["a bare question object", validQuestion],
  ["a wrapper object", { questions: [validQuestion] }],
  ["a non-question entry", [validQuestion, null]],
  ["a nested question array", [[validQuestion]]],
]) {
  test(`rejects ${name}`, async (t) => {
    const root = await fixture(t);
    await writeFile(path.join(root, questionFile), JSON.stringify(data));
    const { errors } = await checkRepository(root, "validate");
    assert.ok(
      errors.some((error) => error.startsWith(`${questionFile}:`)),
      errors.join("\n"),
    );
  });
}

test("checks answer bounds against each question's own options and reports both locations", async (t) => {
  const root = await fixture(t);
  await writeFile(
    path.join(root, questionFile),
    JSON.stringify([
      { ...validQuestion, correctAnswers: 3 },
      {
        id: secondId,
        questionText: "Choose an option.",
        answerOptions: ["One", "Two"],
        correctAnswers: [0, 2],
      },
    ]),
  );
  const { errors } = await checkRepository(root, "validate");
  assert.equal(errors.length, 2);
  assert.ok(
    errors.some(
      (error) =>
        error.startsWith(`${questionFile}:/0/correctAnswers:`) &&
        error.includes("expected 0 through 2"),
    ),
  );
  assert.ok(
    errors.some(
      (error) =>
        error.startsWith(`${questionFile}:/1/correctAnswers/1:`) &&
        error.includes("expected 0 through 1"),
    ),
  );
});

test("schema errors identify an invalid question after a valid question", async (t) => {
  const root = await fixture(t);
  await writeFile(
    path.join(root, questionFile),
    JSON.stringify([
      validQuestion,
      { ...validQuestion, answerOptions: ["Only one option"] },
    ]),
  );
  const { errors } = await checkRepository(root, "validate");
  assert.ok(
    errors.some((error) =>
      error.startsWith(`${questionFile}:/1/answerOptions:`),
    ),
    errors.join("\n"),
  );
});

for (const answer of [0, [0], 2, [2]]) {
  test(`accepts the boundary answer index ${JSON.stringify(answer)}`, async (t) => {
    const root = await fixture(t, {
      ...validQuestion,
      correctAnswers: answer,
    });
    assert.deepEqual((await checkRepository(root, "validate")).errors, []);
  });
}

for (const [name, changes, expected] of [
  [
    "missing required fields",
    { questionText: undefined },
    /required property 'questionText'/,
  ],
  ["unknown properties", { unsupported: true }, /additional properties/],
  ["blank wording", { questionText: "  " }, /pattern/],
  ["invalid difficulty", { difficulty: "advanced" }, /allowed values/],
  ["repeated correct answers", { correctAnswers: [0, 0] }, /duplicate items/],
  [
    "an out-of-range scalar answer",
    { correctAnswers: 3 },
    /\/0\/correctAnswers: answer index 3 is out of range/,
  ],
  [
    "an out-of-range index in multiple answers",
    { correctAnswers: [0, 3] },
    /\/0\/correctAnswers\/1: answer index 3 is out of range/,
  ],
  ["a negative scalar index", { correctAnswers: -1 }, /must be >= 0/],
  ["a negative array index", { correctAnswers: [-1] }, /must be >= 0/],
  ["a fractional scalar index", { correctAnswers: 0.5 }, /must be integer/],
  ["a fractional array index", { correctAnswers: [0.5] }, /must be integer/],
  ["a string answer", { correctAnswers: "Router" }, /must be integer/],
  ["a numeric string answer", { correctAnswers: "0" }, /must be integer/],
  ["string answer indexes", { correctAnswers: ["0"] }, /must be integer/],
  ["a boolean answer", { correctAnswers: true }, /must be integer/],
  ["null answers", { correctAnswers: null }, /must be integer/],
  ["no correct answers", { correctAnswers: [] }, /fewer than 1 items/],
  [
    "duplicate option strings",
    { answerOptions: ["Router", "Router"] },
    /duplicate items/,
  ],
  ["blank option strings", { answerOptions: [" ", "Switch"] }, /pattern/],
  [
    "old option objects",
    {
      answerOptions: [
        { id: "a", text: "Router" },
        { id: "b", text: "Switch" },
      ],
    },
    /must be string/,
  ],
]) {
  test(`rejects ${name} and identifies the question file`, async (t) => {
    const root = await fixture(t, { ...validQuestion, ...changes });
    const { errors } = await checkRepository(root, "validate");
    assert.ok(
      errors.some(
        (error) => error.startsWith(questionFile) && expected.test(error),
      ),
      errors.join("\n"),
    );
  });
}

test("rejects the legacy question format", async (t) => {
  const root = await fixture(t, {
    meta: {},
    question: [{ text: "Old question" }],
  });
  assert.ok((await checkRepository(root, "validate")).errors.length > 0);
});

test("validates JSON outside question directories without treating it as a question", async (t) => {
  const root = await fixture(t);
  await writeFile(path.join(root, "settings.json"), '{"enabled": true}');
  assert.deepEqual((await checkRepository(root, "validate")).errors, []);
  await writeFile(path.join(root, "settings.json"), '{"enabled": true,}');
  assert.ok(
    (await checkRepository(root, "validate")).errors.some((error) =>
      error.startsWith("settings.json:"),
    ),
  );
});

test("fails if a configured exam directory has no questions", async (t) => {
  const root = await fixture(t);
  await rm(path.join(root, "Sample Exam"), { recursive: true });
  assert.ok(
    (await checkRepository(root, "validate")).errors.includes(
      "Sample Exam: no valid JSON topic files found",
    ),
  );
});

test("rejects invalid configuration and invalid schemas", async (t) => {
  const root = await fixture(t);
  await writeFile(path.join(root, "schema.json"), '{"type": "invalid-type"}');
  assert.ok(
    (await checkRepository(root, "validate")).errors.some((error) =>
      error.startsWith("schema.json:"),
    ),
  );
  await writeFile(path.join(root, configFile), '{"questionDirectories": []}');
  assert.ok(
    (await checkRepository(root, "validate")).errors.some((error) =>
      error.startsWith(`${configFile}:`),
    ),
  );
});

test("ignores dependencies but checks tracked files even when ignored", async (t) => {
  const root = await fixture(t);
  await mkdir(path.join(root, "node_modules"));
  await writeFile(path.join(root, "node_modules/broken.json"), "invalid");
  assert.deepEqual((await checkRepository(root, "validate")).errors, []);
  execFileSync("git", ["add", "--force", "node_modules/broken.json"], {
    cwd: root,
  });
  assert.ok(
    (await checkRepository(root, "validate")).errors.some((error) =>
      error.startsWith("node_modules/broken.json:"),
    ),
  );
});

test("formatting preserves values, supports spaces in paths, and is idempotent", async (t) => {
  const root = await fixture(t);
  await writeFile(
    path.join(root, questionFile),
    JSON.stringify([
      validQuestion,
      {
        ...validQuestion,
        questionText: "Choose one device.",
        correctAnswers: 0,
      },
    ]),
  );
  const numbers =
    '{ "large":9007199254740993, "precise":0.1234567890123456789, "text":"café", "nested":[true,null] }\r\n';
  await writeFile(path.join(root, "numbers.json"), numbers);
  assert.ok((await checkRepository(root, "check")).errors.length > 0);
  const before = await readFile(path.join(root, questionFile), "utf8");
  const result = await checkRepository(root, "format");
  assert.deepEqual(result.errors, []);
  assert.ok(result.changed.includes(questionFile));
  assert.deepEqual(
    JSON.parse(await readFile(path.join(root, questionFile), "utf8")),
    JSON.parse(before),
  );
  const formatted = await readFile(path.join(root, "numbers.json"), "utf8");
  assert.match(formatted, /9007199254740993/);
  assert.match(formatted, /0\.1234567890123456789/);
  assert.match(formatted, /café/);
  assert.equal(formatted.includes("\r"), false);
  assert.ok(formatted.endsWith("\n"));
  assert.deepEqual((await checkRepository(root, "check")).errors, []);
  assert.deepEqual((await checkRepository(root, "format")).changed, []);
});

test("all JSON checks skip tracked and untracked content throughout .github", async (t) => {
  const root = await fixture(t);
  const ignoredFiles = new Map([
    [configFile, await readFile(path.join(root, configFile), "utf8")],
    [".github/settings.json", '{ "enabled":true }'],
    [".github/quality/broken.json", '{"unfinished":'],
  ]);
  for (const [file, source] of ignoredFiles) {
    await writeFile(path.join(root, file), source);
  }
  execFileSync("git", ["add", "--", ".github/settings.json"], { cwd: root });

  const before = await checkRepository(root, "check");
  assert.ok(before.errors.some((error) => error.startsWith(questionFile)));
  assert.ok(before.errors.every((error) => !error.startsWith(".github/")));
  const result = await checkRepository(root, "format");
  assert.deepEqual(result.errors, []);
  assert.ok(result.changed.includes(questionFile));
  assert.ok(result.changed.every((file) => !file.startsWith(".github/")));
  assert.deepEqual((await checkRepository(root, "check")).errors, []);
  for (const [file, source] of ignoredFiles) {
    assert.equal(await readFile(path.join(root, file), "utf8"), source);
  }
  const validation = await checkRepository(root, "validate");
  assert.deepEqual(validation.errors, []);
  assert.equal(validation.count, 2);
});

test("formatting does not modify any files when one file contains invalid JSON", async (t) => {
  const root = await fixture(t);
  const before = await readFile(path.join(root, questionFile), "utf8");
  await writeFile(path.join(root, "broken.json"), '{"text": "unfinished",}');
  const result = await checkRepository(root, "format");
  assert.ok(result.errors.some((error) => error.startsWith("broken.json:")));
  assert.equal(await readFile(path.join(root, questionFile), "utf8"), before);
});

test("the CLI fails for invalid content and prints the offending file", async (t) => {
  const root = await fixture(t, {
    ...validQuestion,
    correctAnswers: 3,
  });
  const script = new URL("../scripts/json-quality.mjs", import.meta.url);
  assert.throws(
    () =>
      execFileSync(process.execPath, [script.pathname, "validate"], {
        cwd: root,
        stdio: "pipe",
      }),
    (error) =>
      error.status === 1 && error.stderr.toString().includes(questionFile),
  );
});

for (const directory of [".", ".github/quality"]) {
  test(`the validation CLI checks the repository when run from ${directory}`, async (t) => {
    const root = await fixture(t);
    const script = new URL("../scripts/json-quality.mjs", import.meta.url);
    const output = execFileSync(
      process.execPath,
      [script.pathname, "validate"],
      {
        cwd: path.join(root, directory),
        encoding: "utf8",
      },
    );
    assert.match(output, /JSON validate passed \(2 files\)/);
    await writeFile(path.join(root, questionFile), "invalid JSON");
    assert.throws(
      () =>
        execFileSync(process.execPath, [script.pathname, "validate"], {
          cwd: path.join(root, directory),
          stdio: "pipe",
        }),
      (error) =>
        error.status === 1 && error.stderr.toString().includes(questionFile),
    );
  });
}

for (const [name, source] of [
  ["invalid JSON syntax", "[{}"],
  [
    "an invalid topic schema",
    JSON.stringify([{ ...validQuestion, questionText: undefined }]),
  ],
]) {
  test(`the validation CLI fails for ${name}`, async (t) => {
    const root = await fixture(t);
    await writeFile(path.join(root, questionFile), source);
    const script = new URL("../scripts/json-quality.mjs", import.meta.url);
    assert.throws(
      () =>
        execFileSync(process.execPath, [script.pathname, "validate"], {
          cwd: root,
          stdio: "pipe",
        }),
      (error) =>
        error.status === 1 && error.stderr.toString().includes(questionFile),
    );
  });
}

test("the formatting CLI fails until the formatting fix is applied", async (t) => {
  const root = await fixture(t);
  const cwd = path.join(root, ".github/quality");
  const script = new URL("../scripts/json-quality.mjs", import.meta.url);
  assert.throws(
    () =>
      execFileSync(process.execPath, [script.pathname, "check"], {
        cwd,
        stdio: "pipe",
      }),
    (error) =>
      error.status === 1 &&
      error.stderr
        .toString()
        .includes("npm --prefix .github/quality run format:json"),
  );
  execFileSync(process.execPath, [script.pathname, "format"], { cwd });
  const output = execFileSync(process.execPath, [script.pathname, "check"], {
    cwd,
    encoding: "utf8",
  });
  assert.match(output, /JSON check passed/);
  assert.deepEqual((await checkRepository(root, "check")).errors, []);
});

test("rejects missing and malformed permanent IDs", async (t) => {
  for (const id of [undefined, "bad"]) {
    const root = await fixture(t, { ...validQuestion, id });
    assert.match(
      (await checkRepository(root, "validate")).errors.join(" "),
      /id/,
    );
  }
});
test("rejects duplicate question IDs across files", async (t) => {
  const root = await fixture(t);
  await writeFile(
    path.join(root, objective, "second.json"),
    JSON.stringify([validQuestion]),
  );
  assert.match(
    (await checkRepository(root, "validate")).errors.join(" "),
    /duplicate question id/,
  );
});
