# N10-009

Practice questions and reference data for the CompTIA Network+ N10-009 exam.

## Layout

- `comptia-network-n10-009-exam-objectives.pdf`: the official exam objectives the content is based on.
- `en/exam.json`: exam domains, objectives, and weights.
- `en/glossary.json`: acronyms and terms.
- `en/equipment.json`: the suggested hardware and software list.
- `en/<domain>/<objective>/`: one folder per exam objective, e.g. `en/1.0-Networking-Concepts/1.1-OSI-Reference-Model/`.
  - `scope.json`: what the objective covers.
  - `<Topic>.json`: the questions for one topic.

File formats are defined by `schema.json` (questions) and the `schemas/` folder at the repo root.
