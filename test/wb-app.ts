/** Приложение для сквозных тестов: минимальный предмет без единиц и калькуляторов. Запускается отдельным процессом. */
import { resolve } from "node:path";

import { defineSubject, runWorkbench } from "../src/index.js";

const subject = defineSubject({
  id: "test",
  title: "Тест",
  persona: "Ты помощник.",
  summaryFocus: "Сожми.",
  project: {
    noun: { one: "проект", of: "проекта", many: "проектов" },
    template: "# {{name}}",
    example: "пример",
    files: "заметки",
    sampleFile: "notes.md",
  },
  quantities: {
    units: [],
    argUnit: () => undefined,
    definitions: () => [],
    known: [],
    unsummable: [],
  },
  reviewer: { topic: "", rules: [] },
  tools: () => [],
});

process.exitCode = await runWorkbench({
  root: resolve(import.meta.dirname, ".."),
  entry: import.meta.filename,
  subject: () => Promise.resolve(subject),
  argv: process.argv.slice(2),
});
