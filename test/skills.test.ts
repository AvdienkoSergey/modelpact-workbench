/**
 * Тесты чтения описания навыка.
 *
 * Зачем: если сломается, каталог навыков, который видит модель, будет пустым или неверным.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { estimateTokens, parseSkill } from "../src/skills.js";

test("skill: description from the header or from the first line", () => {
  assert.deepEqual(
    parseSkill("a", "---\ndescription: про конспекты\n---\nтекст"),
    { name: "a", description: "про конспекты", body: "текст" },
  );
  assert.equal(
    parseSkill("b", "# Выводы ESP32\n\nтекст").description,
    "Выводы ESP32",
  );
  assert.equal(estimateTokens("абв"), 1);
});
