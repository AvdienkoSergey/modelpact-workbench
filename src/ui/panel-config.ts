/**
 * Читает настройки боковой панели: файл `side-panel.ts` в корне мастерской.
 *
 *     import { defineSidePanel } from "./src/core/ui/panel-schema.js";
 *
 *     export default defineSidePanel({
 *       width: 40,
 *       notes: { count: 5 },
 *       context: false,
 *       folders: [{ path: "/library", count: 5, name: "Библиотека" }],
 *       order: ["project", "/library", "skills"],
 *     });
 *
 * Что можно написать — в типах panel-schema.ts (редактор подсказывает, tsc проверяет).
 *
 * Зачем: файл пишут руками, в нём бывают ошибки. Лишнее поле, опечатка, папка дважды или путь
 * за пределы мастерской дают ошибку с местом и подсказкой, а не странную панель.
 *
 * Как — разбирать, а не проверять: экспорт файла разбирается один раз в `PanelLayout`, дальше
 * панель ничего не проверяет. Выключенный блок — `{ kind: "hidden" }` без настроек; включённый —
 * `{ kind: "shown", … }`; `order` становится полным порядком, где каждый блок и папка ровно один раз.
 */
import { resolve } from "node:path";

import { HOME } from "../config.js";
import { importSettings } from "../settings-file.js";
import { BLOCKS, type BlockName } from "./panel-schema.js";
import {
  array,
  boolean,
  exact,
  map,
  optional,
  refined,
  where,
  type Decoder,
} from "./decode.js";
import {
  type Brand,
  type Columns,
  type Label,
  type Ordinal,
  type Result,
  fail,
  labelOr,
  ok,
  parseColumns,
  parseLabel,
  parseOrdinal,
} from "./refine.js";

export const PANEL_CONFIG_FILE = resolve(HOME, "side-panel.ts");

/** Блок, который можно выключить. Настройки есть только у включённого. */
export type Toggle<Options extends object = object> =
  | { readonly kind: "hidden" }
  | ({ readonly kind: "shown" } & Readonly<Options>);

/** Папка внутри мастерской: `library`, `projects/relay/notes`, `.` для корня. Без `..`. */
export type FolderPath = Brand<string, "FolderPath">;

export interface Folder {
  readonly path: FolderPath;
  /** Сколько файлов показать; остальные — строкой «… ещё N». */
  readonly count: Ordinal;
  readonly name: Label;
}

/** Файл или подпапка; у книги вместо имени файла — название из оглавлений. */
export interface FolderEntry {
  readonly name: Label;
  readonly isDir: boolean;
}

/** Что в папке: отсутствующая папка — отдельный случай, а не пустой список. */
export type FolderListing =
  | { readonly kind: "missing" }
  | { readonly kind: "listed"; readonly entries: readonly FolderEntry[] };

export interface FolderView {
  readonly folder: Folder;
  readonly listing: FolderListing;
}

/** Место в панели: блок или папка. В готовой раскладке каждый блок и папка — ровно один раз. */
export type Slot =
  | { readonly kind: "block"; readonly block: BlockName }
  | { readonly kind: "folder"; readonly folder: Folder };

export interface PanelLayout {
  /** null: side-panel.ts не задаёт, показывается заголовок предмета. */
  readonly title: Label | null;
  /** Ширина сплита, который открывает /side, в колонках. */
  readonly width: Columns;
  /** Проект; goal — строка с целью из README. */
  readonly project: Toggle<{ readonly goal: boolean }>;
  /** Привязанный конспект и несохранённые ходы. */
  readonly note: Toggle;
  /** Конспекты проекта; count — сколько строк. */
  readonly notes: Toggle<{ readonly count: Ordinal }>;
  /** Навыки; descriptions — писать под именем, когда навык нужен. */
  readonly skills: Toggle<{ readonly descriptions: boolean }>;
  /** Заполнение окна контекста и вложения. */
  readonly context: Toggle;
  /** Модель и режим рассуждений. */
  readonly model: Toggle;
  /** Запросы к моделям; count — сколько последних завершённых показать. */
  readonly requests: Toggle<{ readonly count: Ordinal }>;
  readonly folders: readonly Folder[];
  /** Порядок блоков и папок сверху вниз (из `order`); выключенный блок просто не рисуется на своём месте. */
  readonly order: readonly Slot[];
  /** Внизу: отвечает / ждёт / закрыт и время обновления. */
  readonly status: Toggle;
}

const HIDDEN = { kind: "hidden" } as const;
const SHOWN: Toggle = { kind: "shown" };
const shown = <O extends object>(options: O): Toggle<O> => ({
  kind: "shown",
  ...options,
});
const NOTES_COUNT = 8 as Ordinal;
const REQUESTS_COUNT = 4 as Ordinal;
const FOLDER_COUNT = 5 as Ordinal;
const MIN_WIDTH = 20;
const MAX_WIDTH = 80;

const DEFAULT_FOLDERS: readonly Folder[] = [
  {
    path: "library" as FolderPath,
    count: 10 as Ordinal,
    name: labelOr("Библиотека", "Библиотека"),
  },
];

export const DEFAULT_LAYOUT: PanelLayout = {
  title: null,
  width: 34 as Columns,
  project: shown({ goal: true }),
  note: SHOWN,
  notes: shown({ count: NOTES_COUNT }),
  skills: shown({ descriptions: true }),
  context: SHOWN,
  model: SHOWN,
  requests: shown({ count: REQUESTS_COUNT }),
  folders: DEFAULT_FOLDERS,
  order: [
    ...BLOCKS.map((block): Slot => ({ kind: "block", block })),
    ...DEFAULT_FOLDERS.map((folder): Slot => ({ kind: "folder", folder })),
  ],
  status: SHOWN,
};

// ── Разбор ─────────────────────────────────────────────────────────────────

/** Ширина сплита: уже 20 колонок панель не прочитать, шире 80 она съедает чат. */
const parseSplitWidth = (n: unknown): Result<Columns> => {
  const columns = parseColumns(n);
  if (!columns.ok) return columns;
  return columns.value >= MIN_WIDTH && columns.value <= MAX_WIDTH
    ? columns
    : fail(
        `ширина от ${MIN_WIDTH} до ${MAX_WIDTH} колонок, а не ${columns.value}`,
      );
};

/** `/library`, `library/`, `./library` → `library`; `/` — корень мастерской. Наружу через `..` нельзя. */
export const parseFolderPath = (input: unknown): Result<FolderPath> => {
  if (typeof input !== "string")
    return fail(`ожидался путь строкой, а не ${JSON.stringify(input)}`);
  const parts = input.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes(".."))
    return fail(`путь ${JSON.stringify(input)} выходит за пределы мастерской`);
  return ok((parts.length === 0 ? "." : parts.join("/")) as FolderPath);
};

/** Блок без настроек: true или false. */
const toggle: Decoder<Toggle> = map(boolean, (on) => (on ? SHOWN : HIDDEN));

/** Блок с настройками: true — по умолчанию, false — выключен, объект — включён с этими полями. */
function toggleWith<O extends object>(
  defaults: O,
  options: Decoder<O>,
): Decoder<Toggle<O>> {
  return (input, path) => {
    if (input === true) return ok(shown(defaults));
    if (input === false) return ok(HIDDEN);
    const isObject =
      typeof input === "object" && input !== null && !Array.isArray(input);
    if (!isObject)
      return fail(
        `${path}: ожидалось true, false или объект с настройками, а не ${JSON.stringify(input)}`,
      );
    const parsed = options(input, path);
    return parsed.ok ? ok(shown(parsed.value)) : parsed;
  };
}

const ordinal = refined(parseOrdinal);
const label = refined(parseLabel);

const folderShape = exact({
  path: refined(parseFolderPath),
  count: optional(ordinal, FOLDER_COUNT),
  name: optional(label, null),
});

/** Без name папка подписывается своим путём. */
const folderDecoder: Decoder<Folder> = map(folderShape, (folder) => ({
  path: folder.path,
  count: folder.count,
  name: folder.name ?? labelOr(folder.path, "мастерская"),
}));

/** Первая папка, указанная второй раз. */
function findRepeat(folders: readonly Folder[]): FolderPath | null {
  const seen = new Set<FolderPath>();
  for (const folder of folders) {
    if (seen.has(folder.path)) return folder.path;
    seen.add(folder.path);
  }
  return null;
}

const foldersDecoder: Decoder<readonly Folder[]> = where(
  array(folderDecoder),
  (folders) => {
    const repeat = findRepeat(folders);
    return repeat === null
      ? null
      : `папка ${JSON.stringify(repeat)} указана дважды`;
  },
);

// ── Порядок ────────────────────────────────────────────────────────────────

/** Запись в `order`: имя блока, `"folders"` (все папки, не названные отдельно) или путь одной папки. */
type OrderItem =
  | { readonly kind: "block"; readonly block: BlockName }
  | { readonly kind: "folders" }
  | { readonly kind: "folder"; readonly path: FolderPath };

const isBlockName = (name: string): name is BlockName =>
  BLOCKS.some((block) => block === name);

const orderItem: Decoder<OrderItem> = (input, path) => {
  if (typeof input !== "string")
    return fail(
      `${path}: ожидалось имя блока, "folders" или путь папки, а не ${JSON.stringify(input)}`,
    );
  if (input === "folders") return ok({ kind: "folders" });
  if (isBlockName(input)) return ok({ kind: "block", block: input });
  if (!input.includes("/"))
    return fail(
      `${path}: неизвестный блок ${JSON.stringify(input)}; есть: ${BLOCKS.join(", ")}, folders или путь папки ("/library")`,
    );
  const folder = parseFolderPath(input);
  return folder.ok
    ? ok({ kind: "folder", path: folder.value })
    : fail(`${path}: ${folder.error}`);
};

/** Ключ для поиска повторов: `notes` и `notes` — повтор, `/library` и `library/` — тоже. */
const itemKey = (item: OrderItem): string =>
  item.kind === "block"
    ? item.block
    : item.kind === "folders"
      ? "folders"
      : `/${item.path}`;

function findRepeatedItem(items: readonly OrderItem[]): string | null {
  const seen = new Set<string>();
  for (const item of items) {
    const key = itemKey(item);
    if (seen.has(key)) return key;
    seen.add(key);
  }
  return null;
}

const orderDecoder: Decoder<readonly OrderItem[]> = where(
  array(orderItem),
  (items) => {
    const repeat = findRepeatedItem(items);
    return repeat === null ? null : `${JSON.stringify(repeat)} указано дважды`;
  },
);

/**
 * `order` → полный порядок. Неназванное идёт после названного: блоки в порядке по умолчанию,
 * затем папки. `"folders"` ставит на своё место все папки, не названные отдельно.
 */
function resolveOrder(
  items: readonly OrderItem[],
  folders: readonly Folder[],
): Result<readonly Slot[]> {
  const named = new Set(
    items.filter((i) => i.kind === "folder").map((i) => i.path),
  );
  const unknown = [...named].find(
    (path) => !folders.some((f) => f.path === path),
  );
  if (unknown !== undefined)
    return fail(`order: папки "/${unknown}" нет в folders`);
  const blocks = (list: readonly BlockName[]): Slot[] =>
    list.map((block) => ({ kind: "block", block }));
  const rest = folders
    .filter((f) => !named.has(f.path))
    .map((folder): Slot => ({ kind: "folder", folder }));
  const placed = items.flatMap((item): Slot[] => {
    if (item.kind === "block") return blocks([item.block]);
    if (item.kind === "folders") return rest;
    // Выше проверено, что эта папка есть в folders.
    return [
      { kind: "folder", folder: folders.find((f) => f.path === item.path)! },
    ];
  });
  const listedBlocks = new Set(
    items.flatMap((i) => (i.kind === "block" ? [i.block] : [])),
  );
  const restBlocks = blocks(BLOCKS.filter((block) => !listedBlocks.has(block)));
  const restFolders = items.some((i) => i.kind === "folders") ? [] : rest;
  return ok([...placed, ...restBlocks, ...restFolders]);
}

const d = DEFAULT_LAYOUT;
const rawLayout = exact({
  title: optional(
    map(label, (value): Label | null => value),
    d.title,
  ),
  width: optional(refined(parseSplitWidth), d.width),
  project: optional(
    toggleWith({ goal: true }, exact({ goal: optional(boolean, true) })),
    d.project,
  ),
  note: optional(toggle, d.note),
  notes: optional(
    toggleWith(
      { count: NOTES_COUNT },
      exact({ count: optional(ordinal, NOTES_COUNT) }),
    ),
    d.notes,
  ),
  skills: optional(
    toggleWith(
      { descriptions: true },
      exact({ descriptions: optional(boolean, true) }),
    ),
    d.skills,
  ),
  context: optional(toggle, d.context),
  model: optional(toggle, d.model),
  requests: optional(
    toggleWith(
      { count: REQUESTS_COUNT },
      exact({ count: optional(ordinal, REQUESTS_COUNT) }),
    ),
    d.requests,
  ),
  folders: optional(foldersDecoder, d.folders),
  order: optional(orderDecoder, []),
  status: optional(toggle, d.status),
});

const layoutDecoder: Decoder<PanelLayout> = (input, path) => {
  const raw = rawLayout(input, path);
  if (!raw.ok) return raw;
  const order = resolveOrder(raw.value.order, raw.value.folders);
  return order.ok ? ok({ ...raw.value, order: order.value }) : order;
};

export const parsePanelLayout = (input: unknown): Result<PanelLayout> =>
  layoutDecoder(input, "");

// ── Чтение с диска ─────────────────────────────────────────────────────────

/** Откуда раскладка: файла нет (по умолчанию), разобранный файл или файл, который не разобрать, — и почему. */
export type LayoutSource =
  | { readonly kind: "default" }
  | { readonly kind: "file"; readonly layout: PanelLayout }
  | { readonly kind: "broken"; readonly reason: string };

/** Что рисовать: при битом файле — раскладку по умолчанию, а причину панель покажет. */
export const layoutOf = (source: LayoutSource): PanelLayout =>
  source.kind === "file" ? source.layout : DEFAULT_LAYOUT;

/** Загрузить side-panel.ts; модуль импортируется заново после каждого изменения, панель видит правку сразу. */
export async function loadPanelLayout(
  file = PANEL_CONFIG_FILE,
): Promise<LayoutSource> {
  const exported = await importSettings(file, "defineSidePanel");
  if (exported.kind === "missing") return { kind: "default" };
  if (exported.kind === "broken") return exported;
  const parsed = parsePanelLayout(exported.value);
  return parsed.ok
    ? { kind: "file", layout: parsed.value }
    : { kind: "broken", reason: parsed.error };
}
