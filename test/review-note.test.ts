/**
 * Тесты правок /review-note: куда правка попадает и когда отклоняется.
 *
 * Зачем: выжимка /squeeze живёт в конспекте дольше ходов; если её не проверять, ошибка из неё
 * становится «каноном» и уходит модели при каждом /open.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { applyEdits, targetLabel } from "../src/review-note.js";
import { parseNote } from "../src/notes.js";

const NOTE = [
  "# Физика",
  "",
  "<!-- wb:summary s1 1,2 2026-12-09T10:31:41Z 2026-12-09T10:33:29Z 2026-12-09T10:36:08Z -->",
  "### [s1] Выжимка ходов 1–2",
  "",
  "Возникновение силы Лоренца: вихревые токи тормозят магнит.",
  "",
  "<!-- wb:turn 3 user 2026-12-09T10:34:09Z -->",
  "### [3] Я",
  "",
  "Объясни правило Ленца",
  "",
  "<!-- wb:turn 3 assistant 2026-12-09T10:35:00Z -->",
  "### [3] Модель",
  "",
  "Ток противодействует изменению потока.",
].join("\n");

test("an edit can fix a summary as well as an answer", () => {
  const note = parseNote(NOTE);
  const {
    note: fixed,
    applied,
    rejected,
  } = applyEdits(note, [
    {
      target: { kind: "summary", id: 1 },
      old: "Возникновение силы Лоренца",
      new: "Закон Ленца",
      reason: "это не сила Лоренца",
      severity: "error",
    },
    {
      target: { kind: "summary", id: 2 },
      old: "x",
      new: "y",
      reason: "нет такой",
      severity: "minor",
    },
    {
      target: { kind: "turn", n: 3 },
      old: "Ток противодействует",
      new: "Индуцированный ток противодействует",
      reason: "точнее",
      severity: "minor",
    },
  ]);
  assert.equal(applied.length, 2);
  assert.deepEqual(
    rejected.map((r) => r.why),
    ["нет выжимки [s2]"],
  );
  const summary = fixed.blocks.find((b) => b.kind === "summary")!;
  assert.match(summary.text, /^Закон Ленца: вихревые токи/);
  assert.equal(targetLabel({ kind: "summary", id: 1 }), "[s1]");
  assert.equal(targetLabel({ kind: "turn", n: 3 }), "[3]");
});
