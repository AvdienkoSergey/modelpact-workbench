/**
 * Что можно написать в `side-panel.ts`, настройках боковой панели.
 *
 * Зачем: файл настроек импортирует отсюда и получает подсказки редактора, а `tsc` ловит опечатки до
 * запуска. Поэтому здесь только типы и `defineSidePanel`, без зависимостей.
 *
 * Как: панель всё равно разбирает экспорт файла (`parsePanelLayout`): файл могут поправить и не
 * запустить tsc, так что типы — подсказка, а не проверка.
 */

/** Постоянные блоки панели в порядке по умолчанию. */
export const BLOCKS = [
  "project",
  "note",
  "notes",
  "skills",
  "context",
  "model",
  "requests",
] as const;
export type BlockName = (typeof BLOCKS)[number];

/** Папка мастерской в `folders`. */
export interface FolderConfig {
  /** Путь от корня мастерской: `"/library"`, `"projects/relay/notes"`. Наружу через `..` нельзя. */
  readonly path: string;
  /** Сколько записей показать; остальные — строкой «… ещё N». По умолчанию 5. */
  readonly count?: number;
  /** Заголовок раздела. По умолчанию — путь. */
  readonly name?: string;
}

/** Место в `order`: блок, путь папки из `folders` (начинается с «/») или `"folders"` — все папки, не названные отдельно. */
export type OrderEntry = BlockName | "folders" | `/${string}`;

export interface SidePanelConfig {
  /** Заголовок панели. По умолчанию — заголовок предмета, для электроники «⚡ Мастерская». */
  readonly title?: string;
  /** Ширина сплита, который открывает /side: 20–80 колонок. По умолчанию 34. */
  readonly width?: number;
  /** Проект; `goal` — строка с целью из README (по умолчанию true). */
  readonly project?: boolean | { readonly goal?: boolean };
  /** Привязанный конспект и несохранённые ходы. */
  readonly note?: boolean;
  /** Конспекты проекта; `count` — сколько строк (по умолчанию 8). */
  readonly notes?: boolean | { readonly count?: number };
  /** Навыки: ● включён, ○ нет; `descriptions` — писать под именем, когда навык нужен (по умолчанию true). */
  readonly skills?: boolean | { readonly descriptions?: boolean };
  /** Заполнение окна контекста и вложения. */
  readonly context?: boolean;
  /** Модель и режим рассуждений. */
  readonly model?: boolean;
  /**
   * Запросы к моделям в моменте: слой (ответ, CRAG, сверка чисел, слои, фоновая проверка), модель,
   * ждёт или пишет, сколько токенов прочитано и написано, сколько шёл; внизу итог за сессию.
   * `count` — сколько последних завершённых показать (по умолчанию 4). `false` выключает блок.
   */
  readonly requests?: boolean | { readonly count?: number };
  /** Папки мастерской: что в них. По умолчанию — `/library` как «Библиотека». */
  readonly folders?: readonly FolderConfig[];
  /**
   * Порядок сверху вниз. Неназванное идёт следом: блоки в порядке project, note, notes, skills,
   * context, model, requests, затем папки.
   */
  readonly order?: readonly OrderEntry[];
  /** Внизу: отвечает / ждёт / закрыт и время обновления. */
  readonly status?: boolean;
}

/** Обёртка для подсказок редактора: возвращает настройки как есть. */
export const defineSidePanel = (config: SidePanelConfig): SidePanelConfig =>
  config;
