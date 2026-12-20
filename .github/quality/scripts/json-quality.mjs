import { execFileSync } from "node:child_process";
import { lstat, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import Ajv2020 from "ajv/dist/2020.js";
import { format } from "prettier";

// Explicit options keep local and CI formatting identical without loading plugins.
const formatOptions = {
  parser: "json",
  tabWidth: 2,
  useTabs: false,
  printWidth: 80,
  endOfLine: "lf",
};
const configFile = ".github/quality/package.json";
const schemaFiles = {
  questions: "schema.json",
  exam: "schemas/exam.schema.json",
  glossary: "schemas/glossary.schema.json",
  equipment: "schemas/equipment.schema.json",
  scope: "schemas/scope.schema.json",
};

// Exam content is laid out as <exam>/<language>/<domain>/<objective>/. These
// paths inside it are reserved; every other JSON file is a question array.
function fileKind(file) {
  const [, , ...rest] = file.split("/");
  const name = rest.at(-1);
  if (rest.length === 1 && name === "exam.json") return "exam";
  if (rest.length === 1 && name === "glossary.json") return "glossary";
  if (rest.length === 1 && name === "equipment.json") return "equipment";
  if (rest.length === 3 && name === "scope.json") return "scope";
  return "questions";
}

// Folder names start with their outline number: "5.3-Network-Services-Issues".
const outlineNumber = (folder) => folder.split("-")[0];

// Checks that span files or that JSON Schema cannot express. `valid` holds the
// documents that passed their own schema; `files` lists every JSON path in the
// exam directory, so a file that is present but invalid is not reported twice.
function crossFileErrors(valid, files) {
  const errors = [];
  const duplicates = (file, entries, label = "id") => {
    const seen = new Set();
    for (const [pointer, id] of entries) {
      if (seen.has(id))
        errors.push(`${file}:${pointer}: duplicate ${label} "${id}"`);
      seen.add(id);
    }
  };
  const targetIds = (file, target, list) => {
    if (valid.has(target))
      return new Set(valid.get(target)[list].map((item) => item.id));
    if (!files.includes(target)) errors.push(`${file}: missing ${target}`);
  };

  const checkedFolders = new Set();
  for (const file of files) {
    const parts = file.split("/");
    const folder = parts.slice(0, 4).join("/");
    const examFile = `${parts[0]}/${parts[1]}/exam.json`;
    if (parts.length < 5 || checkedFolders.has(folder) || !valid.has(examFile))
      continue;
    checkedFolders.add(folder);
    const [domain, objective] = [parts[2], parts[3]].map(outlineNumber);
    const listed = valid
      .get(examFile)
      .domains.find(({ id }) => id === domain)
      ?.objectives.some(({ id }) => id === objective);
    if (!listed)
      errors.push(
        `${folder}: ${examFile} has no objective ${objective} in domain ${domain}`,
      );
  }

  // The objectives a question may name as secondary: those in exam.json, or
  // the objective folders that exist when the exam has no outline file.
  const examObjectives = (exam, language) => {
    const examFile = `${exam}/${language}/exam.json`;
    if (valid.has(examFile))
      return new Set(
        valid
          .get(examFile)
          .domains.flatMap(({ objectives }) => objectives.map(({ id }) => id)),
      );
    return new Set(
      files
        .map((other) => other.split("/"))
        .filter(
          (other) =>
            other.length >= 5 && other[0] === exam && other[1] === language,
        )
        .map((other) => outlineNumber(other[3])),
    );
  };
  for (const [file, data] of valid) {
    if (fileKind(file) !== "questions") continue;
    const parts = file.split("/");
    if (!data.some((question) => question.secondaryObjectives)) continue;
    if (parts.length < 5) {
      errors.push(
        `${file}: secondaryObjectives need a question file in an objective folder`,
      );
      continue;
    }
    const primary = outlineNumber(parts[3]);
    const known = examObjectives(parts[0], parts[1]);
    for (const [q, question] of data.entries()) {
      for (const [o, number] of (
        question.secondaryObjectives ?? []
      ).entries()) {
        const pointer = `${file}:/${q}/secondaryObjectives/${o}`;
        if (number === primary)
          errors.push(
            `${pointer}: "${number}" is already the primary objective`,
          );
        else if (!known.has(number))
          errors.push(`${pointer}: unknown objective "${number}"`);
      }
    }
  }

  for (const [file, data] of valid) {
    const parts = file.split("/");
    const scopeFile =
      parts.length >= 5 ? `${parts.slice(0, 4).join("/")}/scope.json` : null;
    const kind = fileKind(file);
    if (kind === "exam") {
      duplicates(
        file,
        data.domains.map(({ id }, d) => [`/domains/${d}/id`, id]),
      );
      duplicates(
        file,
        data.domains.flatMap(({ objectives }, d) =>
          objectives.map(({ id }, o) => [
            `/domains/${d}/objectives/${o}/id`,
            id,
          ]),
        ),
      );
      const weights = data.domains.map(({ weight }) => weight);
      if (
        weights.some((weight) => weight !== undefined) &&
        (weights.includes(undefined) ||
          weights.reduce((total, weight) => total + weight) !== 100)
      )
        errors.push(
          `${file}:/domains: every domain needs a weight and the weights must total 100`,
        );
    } else if (kind === "glossary") {
      duplicates(
        file,
        data.terms.map(({ id }, t) => [`/terms/${t}/id`, id]),
      );
      duplicates(
        file,
        data.terms.flatMap(({ officialAcronym, abbreviation }, t) =>
          officialAcronym ? [[`/terms/${t}/abbreviation`, abbreviation]] : [],
        ),
        "official acronym",
      );
    } else if (kind === "equipment") {
      duplicates(
        file,
        data.categories.map(({ title }, c) => [
          `/categories/${c}/title`,
          title,
        ]),
        "category",
      );
    } else if (kind === "scope") {
      const number = outlineNumber(parts[3]);
      if (data.objective !== number)
        errors.push(
          `${file}:/objective: expected "${number}" to match the folder name`,
        );
      duplicates(
        file,
        data.topics.map(({ id }, t) => [`/topics/${t}/id`, id]),
      );
      if (!data.topics.some((topic) => topic.terms)) continue;
      const glossary = `${parts[0]}/${parts[1]}/glossary.json`;
      const terms = targetIds(file, glossary, "terms");
      if (!terms) continue;
      for (const [t, topic] of data.topics.entries()) {
        for (const [i, term] of (topic.terms ?? []).entries()) {
          if (!terms.has(term))
            errors.push(
              `${file}:/topics/${t}/terms/${i}: unknown term "${term}"`,
            );
        }
      }
    } else if (data.some((question) => question.topics)) {
      if (!scopeFile) {
        errors.push(
          `${file}: topics need a question file in an objective folder`,
        );
        continue;
      }
      const topics = targetIds(file, scopeFile, "topics");
      if (!topics) continue;
      for (const [q, question] of data.entries()) {
        for (const [t, topic] of (question.topics ?? []).entries()) {
          if (!topics.has(topic))
            errors.push(`${file}:/${q}/topics/${t}: unknown topic "${topic}"`);
        }
      }
    }
  }
  return errors;
}

export async function checkRepository(root, mode) {
  if (!["validate", "check", "format"].includes(mode)) {
    throw new Error(
      "Usage: node .github/quality/scripts/json-quality.mjs <validate|check|format>",
    );
  }

  // Include new files locally, respect .gitignore, and handle spaces in paths.
  const files = [
    ...new Set(
      execFileSync(
        "git",
        [
          "ls-files",
          "--cached",
          "--others",
          "--exclude-standard",
          "-z",
          "--",
          "*.json",
          ":(top,exclude).github/**",
        ],
        { cwd: root, encoding: "utf8" },
      )
        .split("\0")
        .filter(Boolean),
    ),
  ].sort();
  const documents = new Map();
  const errors = [];
  const changed = [];

  for (const file of files) {
    try {
      const fullPath = path.join(root, file);
      const info = await lstat(fullPath);
      if (!info.isFile())
        throw new Error("JSON must be a regular file, not a symbolic link");
      const source = await readFile(fullPath, "utf8");
      // Parse first: formatting must never repair invalid JSON syntax silently.
      documents.set(file, { source, data: JSON.parse(source) });
    } catch (error) {
      if (error.code !== "ENOENT") errors.push(`${file}: ${error.message}`);
    }
  }

  if (mode === "validate") {
    // Read the tooling configuration without including it in reviewed content.
    let config;
    try {
      config = JSON.parse(await readFile(path.join(root, configFile), "utf8"));
    } catch (error) {
      errors.push(`${configFile}: cannot load configuration: ${error.message}`);
      return { errors, changed, count: documents.size };
    }
    if (!documents.has("schema.json"))
      errors.push("schema.json: a valid topic schema is required");
    const directories = config?.questionDirectories;
    if (
      !Array.isArray(directories) ||
      directories.length === 0 ||
      directories.some(
        (directory) =>
          typeof directory !== "string" ||
          !/^[^./\\][^/\\]*$/.test(directory) ||
          directory === "node_modules",
      )
    ) {
      errors.push(
        `${configFile}: questionDirectories must list top-level exam directories`,
      );
      return { errors, changed, count: documents.size };
    }

    const validators = new Map();
    const questionIds = new Map();
    const ajv = new Ajv2020({ allErrors: true });
    for (const file of Object.values(schemaFiles)) {
      if (!documents.has(file)) continue;
      try {
        validators.set(file, ajv.compile(documents.get(file).data));
      } catch (error) {
        errors.push(`${file}: ${error.message}`);
      }
    }

    for (const directory of directories) {
      const topics = [...documents].filter(([file]) =>
        file.startsWith(`${directory}/`),
      );
      if (
        !topics.some(
          ([file, { data }]) =>
            fileKind(file) === "questions" && Array.isArray(data),
        )
      ) {
        errors.push(`${directory}: no valid JSON topic files found`);
      }
      const valid = new Map();
      for (const [file, { data }] of topics) {
        const kind = fileKind(file);
        const schemaFile = schemaFiles[kind];
        const validate = validators.get(schemaFile);
        if (!validate) {
          if (!documents.has(schemaFile))
            errors.push(`${file}: missing ${schemaFile}`);
          continue;
        }
        if (!validate(data)) {
          for (const error of validate.errors) {
            errors.push(
              `${file}:${error.instancePath || "/"}: ${error.message}`,
            );
          }
          continue;
        }
        valid.set(file, data);
        if (kind !== "questions") continue;
        for (const [questionIndex, question] of data.entries()) {
          const location = `${file}:/${questionIndex}/id`;
          const first = questionIds.get(question.id);
          if (first)
            errors.push(
              `${location}: duplicate question id ${question.id} (first seen at ${first})`,
            );
          else questionIds.set(question.id, location);
          const answersAreArray = Array.isArray(question.correctAnswers);
          const indexes = answersAreArray
            ? question.correctAnswers
            : [question.correctAnswers];
          for (const [position, index] of indexes.entries()) {
            if (index >= question.answerOptions.length) {
              const answerPath = answersAreArray
                ? `/${questionIndex}/correctAnswers/${position}`
                : `/${questionIndex}/correctAnswers`;
              errors.push(
                `${file}:${answerPath}: answer index ${index} is out of range; expected 0 through ${question.answerOptions.length - 1}`,
              );
            }
          }
        }
      }
      errors.push(
        ...crossFileErrors(
          valid,
          topics.map(([file]) => file),
        ),
      );
    }
  } else {
    const updates = [];
    for (const [file, { source }] of documents) {
      const formatted = await format(source, formatOptions);
      if (formatted !== source) {
        changed.push(file);
        updates.push([file, formatted]);
        if (mode === "check")
          errors.push(
            `${file}: run npm --prefix .github/quality run format:json`,
          );
      }
    }
    // Leave all files untouched if any document has invalid JSON.
    if (mode === "format" && errors.length === 0) {
      for (const [file, formatted] of updates) {
        await writeFile(path.join(root, file), formatted, "utf8");
      }
    }
  }
  return { errors, changed, count: documents.size };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const mode = process.argv[2];
    // npm runs scripts from the tooling directory; always check the entire repo.
    const root = execFileSync("git", ["rev-parse", "--show-toplevel"], {
      encoding: "utf8",
    }).trim();
    const result = await checkRepository(root, mode);
    for (const error of result.errors) console.error(error);
    if (result.errors.length) {
      process.exitCode = 1;
    } else {
      console.log(`JSON ${mode} passed (${result.count} files).`);
      if (mode === "format")
        console.log(`Formatted ${result.changed.length} files.`);
    }
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
