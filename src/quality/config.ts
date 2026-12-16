/**
 * `quality.ts` в разобранном виде: фильтр мусора для поиска и автопроверка ответов.
 *
 * Зачем: это списки, которые человек подстраивает — какие фрагменты мусор, какие ответы
 * проверять, — поэтому они в файле рядом с `side-panel.ts`, а не в коде. Замер 2026-12-09
 * на 24 вопросах с известными страницами: фильтр убрал мусор из первых трёх (5 → 0) и не
 * потерял ни одной нужной страницы.
 *
 * Как — разбирать, а не проверять: экспорт разбирается один раз в `Quality`; выключенная часть —
 * `{ kind: "off" }` без настроек. Битый файл даёт настройки по умолчанию и причину.
 * Разобранный файл хранится, пока он не изменится на диске.
 */
import { statSync } from "node:fs";
import { resolve } from "node:path";

import { parseLink, type CloudLink } from "../cloud.js";
import { config, HOME } from "../config.js";
import { importSettings } from "../settings-file.js";
import {
  array,
  boolean,
  exact,
  optional,
  string,
  type Decoder,
} from "../ui/decode.js";
import { fail, ok, type Result } from "../ui/refine.js";

export const QUALITY_FILE = resolve(HOME, "quality.ts");

export interface JunkFilter {
  readonly minLetterShare: number;
  readonly maxShortWordShare: number;
  readonly drop: readonly RegExp[];
  readonly keep: readonly RegExp[];
}

export interface AutoReview {
  readonly words: readonly string[];
  readonly numbers: boolean;
  readonly objections: boolean;
  readonly saveVerdicts: boolean;
}

export type Switch<T> =
  { readonly kind: "off" } | ({ readonly kind: "on" } & T);

export interface Quality {
  readonly junk: Switch<JunkFilter>;
  readonly autoReview: Switch<AutoReview>;
  /** Слои цикла уточнений по порядку (chat/layers.ts); пусто — числа без источника только помечаются. */
  readonly layers: readonly CloudLink[];
  /**
   * Модели, которые сверяют числа со ссылкой: говорит ли фрагмент то же (chat/book-claims.ts).
   * Спрашивается первая, что отвечает: облачная при WB_CLOUD=off пропускается. Пусто — не сверять.
   */
  readonly bookCheck: readonly CloudLink[];
}

/**
 * Слова ядра, после которых ответ стоит проверить: опасность и «записал в файл». Слова темы
 * (для электроники — GPIO, реле, литий…) даёт предмет: Subject.reviewWords; файл quality.ts
 * заменяет весь список.
 */
export const DEFAULT_REVIEW_WORDS: readonly string[] = [
  "сгор",
  "безопасн",
  "записал",
  "README",
];

/** Пороги подобраны 2026-12-09 на Ландсберге, Парселле и Платте: выпадают рисунки, таблицы, страницы формул, а не проза. */
const DEFAULT_JUNK: JunkFilter = {
  minLetterShare: 0.55,
  maxShortWordShare: 0.25,
  drop: [],
  keep: [],
};
const DEFAULT_REVIEW: AutoReview = {
  words: DEFAULT_REVIEW_WORDS,
  numbers: false,
  objections: true,
  saveVerdicts: true,
};

/** Локальная модель проверки, потом облако: дешёвый слой первым, сильный последним. */
export const DEFAULT_LAYERS: readonly CloudLink[] = [
  { kind: "ollama", model: config.models.check },
  { kind: "claude", model: "sonnet" },
  { kind: "claude", model: "opus" },
];

/**
 * Модель чата: она уже в памяти, и на `wb bench --found` (2026-12-16, «нет» из поиска библиотеки)
 * gemma4:12b один раз сверила не хуже haiku (18/20 у обеих) и быстрее (6,1 с против 9,5 с).
 */
export const DEFAULT_BOOK_CHECK: readonly CloudLink[] = [
  { kind: "ollama", model: config.models.main },
];

export const DEFAULT_QUALITY: Quality = {
  junk: { kind: "on", ...DEFAULT_JUNK },
  autoReview: { kind: "on", ...DEFAULT_REVIEW },
  layers: DEFAULT_LAYERS,
  bookCheck: DEFAULT_BOOK_CHECK,
};

// ── Разбор ─────────────────────────────────────────────────────────────────

const at = (path: string, error: string): Result<never> =>
  fail(path === "" ? error : `${path}: ${error}`);

const positiveInt: Decoder<number> = (input, path) =>
  Number.isInteger(input) && (input as number) > 0
    ? ok(input as number)
    : at(path, `ожидалось целое > 0, а не ${JSON.stringify(input)}`);

const share: Decoder<number> = (input, path) =>
  typeof input === "number" && input >= 0 && input <= 1
    ? ok(input)
    : at(path, `ожидалась доля от 0 до 1, а не ${JSON.stringify(input)}`);

const regex: Decoder<RegExp> = (input, path) => {
  if (typeof input !== "string")
    return at(
      path,
      `ожидалось регулярное выражение строкой, а не ${JSON.stringify(input)}`,
    );
  try {
    return ok(new RegExp(input, "iu"));
  } catch (error) {
    return at(
      path,
      `неверное регулярное выражение ${JSON.stringify(input)}: ${(error as Error).message}`,
    );
  }
};

const nonEmptyWord: Decoder<string> = (input, path) => {
  const word = string(input, path);
  if (!word.ok) return word;
  return word.value.trim() === ""
    ? at(path, "пустое слово")
    : ok(word.value.trim());
};

/** Слой: `ollama:<модель>`, `sonnet`, `opus`, `haiku`, `claude:<id>`, `openai:<модель>`. */
const layer: Decoder<CloudLink> = (input, path) => {
  const word = string(input, path);
  if (!word.ok) return word;
  const parsed = parseLink(word.value.trim());
  return parsed.ok ? ok(parsed.link) : at(path, parsed.problem);
};

/** true — по умолчанию, false — выключено, объект — включено с этими полями. */
function switchWith<T extends object>(
  defaults: T,
  options: Decoder<T>,
): Decoder<Switch<T>> {
  return (input, path) => {
    if (input === true) return ok({ kind: "on", ...defaults });
    if (input === false) return ok({ kind: "off" });
    const isObject =
      typeof input === "object" && input !== null && !Array.isArray(input);
    if (!isObject)
      return at(
        path,
        `ожидалось true, false или объект с настройками, а не ${JSON.stringify(input)}`,
      );
    const parsed = options(input, path);
    return parsed.ok ? ok({ kind: "on", ...parsed.value }) : parsed;
  };
}

const junkFields: Decoder<JunkFilter> = (input, path) => {
  const raw = exact({
    // Принимается, чтобы прежний quality.ts не стал ошибкой; не действует — почему, см. schema.ts.
    minLineChars: optional(positiveInt, 0),
    minLetterShare: optional(share, DEFAULT_JUNK.minLetterShare),
    maxShortWordShare: optional(share, DEFAULT_JUNK.maxShortWordShare),
    dropIfMatches: optional(array(regex), []),
    keepIfMatches: optional(array(regex), []),
  })(input, path);
  if (!raw.ok) return raw;
  const { minLetterShare, maxShortWordShare, dropIfMatches, keepIfMatches } =
    raw.value;
  return ok({
    minLetterShare,
    maxShortWordShare,
    drop: dropIfMatches,
    keep: keepIfMatches,
  });
};

/** Настройки по умолчанию со словами предмета: их берут, когда в quality.ts нет поля words. */
export function withReviewWords(words: readonly string[]): Quality {
  return {
    ...DEFAULT_QUALITY,
    autoReview: { kind: "on", ...DEFAULT_REVIEW, words },
  };
}

const makeReviewFields = (review: AutoReview): Decoder<AutoReview> =>
  exact({
    words: optional(array(nonEmptyWord), review.words),
    numbers: optional(boolean, review.numbers),
    objections: optional(boolean, review.objections),
    saveVerdicts: optional(boolean, review.saveVerdicts),
  });

const searchFields = exact({
  junk: optional(switchWith(DEFAULT_JUNK, junkFields), DEFAULT_QUALITY.junk),
});

/** Разбор quality.ts; нет поля — значение из `defaults`. */
function makeQualityDecoder(defaults: Quality): Decoder<Quality> {
  const review =
    defaults.autoReview.kind === "on"
      ? defaults.autoReview
      : { kind: "on" as const, ...DEFAULT_REVIEW };
  return (input, path) => {
    const raw = exact({
      search: optional(searchFields, { junk: defaults.junk }),
      autoReview: optional(
        switchWith(review, makeReviewFields(review)),
        defaults.autoReview,
      ),
      layers: optional(array(layer), defaults.layers),
      bookCheck: optional(array(layer), defaults.bookCheck),
    })(input, path);
    return raw.ok
      ? ok({
          junk: raw.value.search.junk,
          autoReview: raw.value.autoReview,
          layers: raw.value.layers,
          bookCheck: raw.value.bookCheck,
        })
      : raw;
  };
}

export const parseQuality = (
  input: unknown,
  defaults: Quality = DEFAULT_QUALITY,
): Result<Quality> => makeQualityDecoder(defaults)(input, "");

// ── Чтение с диска ─────────────────────────────────────────────────────────

/** Настройки, по которым работать, и — если файл битый — почему взяты настройки по умолчанию. */
export interface LoadedQuality {
  readonly quality: Quality;
  readonly problem: string | null;
}

let cached: {
  readonly file: string;
  readonly changed: number;
  readonly defaults: Quality;
  readonly loaded: LoadedQuality;
} | null = null;

const changedAt = (file: string): number => {
  try {
    return statSync(file).mtimeMs;
  } catch {
    return -1;
  }
};

/**
 * quality.ts или `defaults`, если файла нет. Перечитывается только после изменения файла.
 * `defaults` — настройки со словами предмета (withReviewWords).
 */
export async function loadQuality(
  file = QUALITY_FILE,
  defaults: Quality = DEFAULT_QUALITY,
): Promise<LoadedQuality> {
  const changed = changedAt(file);
  if (
    cached?.file === file &&
    cached.changed === changed &&
    cached.defaults === defaults
  )
    return cached.loaded;
  const exported = await importSettings(file, "defineQuality");
  const loaded = toLoaded(exported, defaults);
  cached = { file, changed, defaults, loaded };
  return loaded;
}

function toLoaded(
  exported: Awaited<ReturnType<typeof importSettings>>,
  defaults: Quality,
): LoadedQuality {
  if (exported.kind === "missing") return { quality: defaults, problem: null };
  if (exported.kind === "broken")
    return { quality: defaults, problem: `quality.ts: ${exported.reason}` };
  const parsed = parseQuality(exported.value, defaults);
  return parsed.ok
    ? { quality: parsed.value, problem: null }
    : { quality: defaults, problem: `quality.ts: ${parsed.error}` };
}

// ── Мусор ──────────────────────────────────────────────────────────────────

const LETTER = /\p{L}/gu;
const WORD = /^\p{L}+$/u;
const EDGE_PUNCTUATION = /^\P{L}+|\P{L}+$/gu;

/** Настоящие слова из 1–2 букв; остальные такие «слова» — обрывки формул и надписей на рисунках. */
const REAL_SHORT_WORDS = new Set([
  ..."в и к с у о а я на не по от до из за же ли бы то мы вы он но да ее её их ни во со об ей им ко т е см".split(
    " ",
  ),
  ..."a an of to in is it on at by or as be we if no so do up".split(" "),
]);

/** Доля токенов-обрывков: «слов» из 1–2 букв, которых нет в языке (dA, Ox, ae, Ау). */
function shortWordShare(text: string): number {
  const tokens = text.split(/\s+/).filter((token) => token !== "");
  const words = tokens
    .map((token) => token.replace(EDGE_PUNCTUATION, ""))
    .filter((word) => WORD.test(word));
  const orphans = words.filter(
    (word) => word.length <= 2 && !REAL_SHORT_WORDS.has(word.toLowerCase()),
  );
  return orphans.length / Math.max(1, tokens.length);
}

/** Фрагмент книги, который не текст: подписи к рисунку, список деталей, таблица чисел, формулы. Чистая функция. */
export function isJunk(text: string, filter: JunkFilter): boolean {
  if (filter.keep.some((re) => re.test(text))) return false;
  if (filter.drop.some((re) => re.test(text))) return true;
  const letters = (text.match(LETTER) ?? []).length / Math.max(1, text.length);
  return (
    letters < filter.minLetterShare ||
    shortWordShare(text) > filter.maxShortWordShare
  );
}
