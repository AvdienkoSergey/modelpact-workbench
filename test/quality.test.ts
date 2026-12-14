/**
 * Тесты настроек quality.ts (src/core/quality): фильтр мусора для поиска и правила автопроверки.
 *
 * Зачем: если сломается, подписи к рисункам и списки деталей снова пойдут модели, или опечатка в
 * файле молча выключит фильтр.
 */
import assert from "node:assert/strict";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  DEFAULT_QUALITY,
  isJunk,
  loadQuality,
  parseQuality,
  type JunkFilter,
} from "../src/quality/config.js";

const filterOf = (q = DEFAULT_QUALITY): JunkFilter => {
  if (q.junk.kind !== "on") throw new Error("junk filter is off");
  return q.junk;
};

const PARTS_LIST =
  "Компоненты\nРезисторы\n470 Ом (1)\n10 кОм (9)\n100 кОм (1)\nКонденсаторы\n0,01 мкФ (1)\n0,1 мкФ (1)\nLM7805 (1)\n1N4148 (1)";
const PROSE =
  "Когда ток подается на катушку, а затем отключается, это вызывает кратковременный выброс энергии, накопленной в катушке, " +
  "и в результате может повредиться транзистор, который переключает реле в этой схеме.";

test("a parts list from a figure is junk, a paragraph of text is not", () => {
  assert.equal(isJunk(PARTS_LIST, filterOf()), true);
  assert.equal(isJunk(PROSE, filterOf()), false);
});

test("keepIfMatches wins over the rules, dropIfMatches drops text that passes them", () => {
  const parsed = parseQuality({
    search: {
      junk: { keepIfMatches: ["Резисторы"], dropIfMatches: ["выброс энергии"] },
    },
  });
  assert.ok(parsed.ok);
  assert.equal(isJunk(PARTS_LIST, filterOf(parsed.value)), false);
  assert.equal(isJunk(PROSE, filterOf(parsed.value)), true);
});

test("no fields — defaults; false — the part is off", () => {
  const empty = parseQuality({});
  assert.ok(empty.ok);
  assert.deepEqual(empty.value, DEFAULT_QUALITY);
  const off = parseQuality({ search: { junk: false }, autoReview: false });
  assert.ok(off.ok);
  assert.equal(off.value.junk.kind, "off");
  assert.equal(off.value.autoReview.kind, "off");
});

test("a typo or a wrong value is an error with the field path, not silence", () => {
  const typo = parseQuality({ search: { junk: { minLineChar: 30 } } });
  assert.ok(!typo.ok);
  assert.match(typo.error, /search\.junk: лишнее поле "minLineChar"/);
  const share = parseQuality({ search: { junk: { minLetterShare: 55 } } });
  assert.ok(!share.ok);
  assert.match(share.error, /minLetterShare: ожидалась доля от 0 до 1/);
  const regex = parseQuality({ search: { junk: { dropIfMatches: ["(("] } } });
  assert.ok(!regex.ok);
  assert.match(regex.error, /неверное регулярное выражение/);
  const words = parseQuality({ autoReview: { words: ["реле", " "] } });
  assert.ok(!words.ok);
  assert.match(words.error, /autoReview\.words\[1\]: пустое слово/);
});

test("the file on disk: read, and a broken file gives the defaults and says why", async () => {
  const dir = await mkdtemp(join(tmpdir(), "wb-quality-"));
  const good = join(dir, "good.ts");
  await writeFile(
    good,
    "export default { autoReview: { words: ['реле'], numbers: false } };\n",
  );
  const loaded = await loadQuality(good);
  assert.equal(loaded.problem, null);
  assert.equal(loaded.quality.autoReview.kind, "on");
  assert.deepEqual(loaded.quality.autoReview.words, ["реле"]);

  const broken = join(dir, "broken.ts");
  await writeFile(broken, "export default { search: { junk: 'yes' } };\n");
  const fallback = await loadQuality(broken);
  assert.deepEqual(fallback.quality, DEFAULT_QUALITY);
  assert.match(
    fallback.problem ?? "",
    /quality\.ts: search\.junk: ожидалось true, false или объект/,
  );

  const missing = await loadQuality(join(dir, "none.ts"));
  assert.equal(missing.problem, null);
});
