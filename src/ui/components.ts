/**
 * Компоненты интерфейса: чистые функции «данные → Block».
 *
 * Зачем: они ничего не печатают, не читают файлов и не знают о цветах — только смысл (тон).
 * Поэтому один компонент можно напечатать в цвете, без цвета или проверить в тесте.
 */
import { basename } from "node:path";

import type { Attachment } from "../chat/attachments.js";
import {
  type ContextFill,
  freeShare,
  pressure,
  tokens,
  type Pressure,
} from "./context.js";
import type { BlockName } from "./panel-schema.js";
import {
  type Folder,
  type FolderListing,
  type FolderView,
  layoutOf,
  type LayoutSource,
  type PanelLayout,
  type Toggle,
} from "./panel-config.js";
import {
  type Columns,
  type Count,
  type Instant,
  type Label,
  type NonEmptyArray,
  type Ordinal,
  columnsOr,
  labelOr,
  nonEmpty,
} from "./refine.js";
import type {
  QueueItem,
  QueueTotal,
  RequestQueue,
  StoredQueue,
} from "./requests.js";
import {
  currentNote,
  type NoteView,
  notesDir,
  type Skill,
  type Snapshot,
} from "./snapshot.js";
import {
  accent,
  bad,
  type Block,
  extra,
  fit,
  good,
  joinWith,
  type Line,
  muted,
  plain,
  plural,
  s,
  strong,
  warn,
  width,
  type Span,
  type Tone,
  wrapWords,
} from "./text.js";

const toneOf: Readonly<Record<Pressure, Tone>> = {
  roomy: "good",
  tight: "warn",
  critical: "bad",
};
const dot = muted(" · ");

/** Подпись перед полосой: «контекст» в строке состояния; в панели её нет (там у раздела заголовок). */
export type BarCaption = "labeled" | "bare";

/** `███░░░░░░░` + `3.1k/16.4k · свободно 81%`. Ширина полосы — параметр, а не константа. */
export function contextBar(
  fill: ContextFill,
  bar: Columns,
  caption: BarCaption = "labeled",
): Line {
  const labeled = caption === "labeled";
  const head = labeled ? [muted("контекст ")] : [];
  switch (fill.kind) {
    case "unknown":
      return [
        muted(
          labeled
            ? "контекст: появится после первого ответа"
            : "после первого ответа",
        ),
      ];
    case "unbounded":
      return [...head, muted(`${tokens(fill.used)} · без предела`)];
    case "bounded": {
      const tone = toneOf[pressure(fill)];
      const free = freeShare(fill);
      const filled = Math.round((1 - free) * bar);
      return [
        ...head,
        s(tone, "█".repeat(filled) + "░".repeat(bar - filled)),
        muted(` ${tokens(fill.used)}/${tokens(fill.total)} · свободно `),
        s(tone, `${Math.round(free * 100)}%`),
      ];
    }
  }
}

const thinkText = { on: "всегда", auto: "auto (по словам)" } as const;

/** Строка состояния под каждым ответом и предупреждение, когда контекст почти заполнен. */
export function statusLine(snap: Snapshot): Block {
  const parts: Line[] = [contextBar(snap.context, 12 as Columns)];
  if (snap.attachments > 0)
    parts.push([extra(`вложений: ${snap.attachments}`)]);
  if (snap.project.kind === "chosen")
    parts.push([muted(`проект: ${snap.project.name}`)]);
  const active = snap.skills.filter((sk) => sk.active).map((sk) => sk.name);
  if (active.length > 0) parts.push([muted(`навыки: ${active.join(", ")}`)]);
  const note = currentNote(snap.notes);
  if (note !== null)
    parts.push([
      muted(`конспект: ${note.title}`),
      ...(note.unsaved > 0
        ? [
            warn(
              ` (не сохранено: ${plural(note.unsaved, ["ход", "хода", "ходов"])})`,
            ),
          ]
        : []),
    ]);
  if (!snap.library.autoSearch) parts.push([muted("библиотека: выкл")]);
  if (snap.think !== "off")
    parts.push([extra(`🧠 рассуждения: ${thinkText[snap.think]}`)]);
  const lines: Line[] = [joinWith(dot, parts)];
  if (pressure(snap.context) === "critical")
    lines.push([
      warn(
        "! контекст почти закончился: /compact сожмёт разговор, /save сохранит его, /new начнёт заново",
      ),
    ]);
  return lines;
}

/** Есть ли чат: жив, закрыт через /quit или пропал без него. */
export type Presence = "live" | "closed" | "vanished";

/** Что панель знает о чате: снимка нет, снимок битый (с причиной) или снимок плюс жив ли чат. */
export type PanelView =
  | { readonly kind: "missing" }
  | { readonly kind: "broken"; readonly reason: string }
  | {
      readonly kind: "snapshot";
      readonly snapshot: Snapshot;
      readonly presence: Presence;
    };

const clock = (at: Instant): string =>
  new Date(at).toLocaleTimeString("ru-RU", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });

/** Раздел панели: пустая строка, заголовок и, если есть, пометка рядом. */
const sectionHead = (title: string, note?: string): Line[] => [
  [],
  [
    accent(title),
    ...(note === undefined || note === "" ? [] : [muted(` ${note}`)]),
  ],
];
/** Строка раздела с отступом. */
const item = (...spans: Span[]): Line => [plain("  "), ...spans];
/** Отступ строк раздела в колонках: `item`, плюс «● » перед описанием навыка. */
const ITEM_INDENT = 2;
const DESCRIPTION_INDENT = 4;
const DESCRIPTION_LINES = 3 as Ordinal;
const TITLE_LINES = 2 as Ordinal;

/** Длинная строка раздела переносится по словам; следующие строки выравниваются по тексту после `marker`. */
function wrappedItem(
  marker: string,
  text: string,
  tone: Tone,
  w: Columns,
  maxLines: Ordinal,
): Line[] {
  const markerWidth = [...marker].length;
  const rows = wrapWords(
    text,
    columnsOr(w - ITEM_INDENT - markerWidth, 8),
    maxLines,
  );
  return rows.map((row, i) =>
    item(muted(i === 0 ? marker : " ".repeat(markerWidth)), s(tone, row)),
  );
}

function projectSection(project: Snapshot["project"], goal: boolean): Line[] {
  if (project.kind === "none")
    return [...sectionHead("ПРОЕКТ"), item(muted("не выбран · /project"))];
  const goalRow =
    goal && project.goal !== null ? [item(muted(project.goal))] : [];
  return [...sectionHead("ПРОЕКТ"), item(strong(project.name)), ...goalRow];
}

function noteSection(note: NoteView | null): Line[] {
  if (note === null)
    return [...sectionHead("КОНСПЕКТ"), item(muted("не привязан · /save"))];
  const unsaved =
    note.unsaved > 0
      ? [
          item(
            warn(
              `не сохранено: ${plural(note.unsaved, ["ход", "хода", "ходов"])} · /save`,
            ),
          ),
        ]
      : [];
  return [
    ...sectionHead("КОНСПЕКТ"),
    item(
      good("● "),
      plain(note.title),
      ...(note.unsaved > 0 ? [warn(` +${note.unsaved}`)] : []),
    ),
    ...unsaved,
  ];
}

/** Первые `count` конспектов; текущий — зелёный. */
function notesSection(
  count: Ordinal,
  snap: Snapshot,
  current: NoteView | null,
): Line[] {
  const items = snap.notes.items;
  const shown = items.slice(0, count);
  const empty = items.length === 0 ? [item(muted("пока нет"))] : [];
  const rows = shown.map((n, i) =>
    item(
      muted(`${i + 1}. `),
      current?.ordinal === i + 1 ? good(n.title) : plain(n.title),
      muted(` · ${n.turns}`),
    ),
  );
  const more =
    items.length > shown.length
      ? [item(muted(`… ещё ${items.length - shown.length} · /notes`))]
      : [];
  return [
    ...sectionHead("КОНСПЕКТЫ", `(${items.length}) ${notesDir(snap.project)}`),
    ...empty,
    ...rows,
    ...more,
  ];
}

/** Навык: имя, а под ним — когда он нужен (описание из шапки файла), с переносом по словам. */
function skillRows(skill: Skill, descriptions: boolean, w: Columns): Line[] {
  const name = item(
    skill.active ? good("● ") : muted("○ "),
    skill.active ? plain(skill.name) : muted(skill.name),
  );
  if (!descriptions) return [name];
  const wrapped = wrapWords(
    skill.description,
    columnsOr(w - DESCRIPTION_INDENT, 8),
    DESCRIPTION_LINES,
  );
  return [
    name,
    ...wrapped.map((row): Line => [
      plain(" ".repeat(DESCRIPTION_INDENT)),
      muted(row),
    ]),
  ];
}

function skillsSection(
  skills: Snapshot["skills"],
  descriptions: boolean,
  w: Columns,
): Line[] {
  const empty = skills.length === 0 ? [item(muted("нет · skills/"))] : [];
  const rows = skills.flatMap((sk) => skillRows(sk, descriptions, w));
  return [...sectionHead("НАВЫКИ"), ...empty, ...rows];
}

/** С пределом — полоса во всю ширину и подпись на следующей строке; иначе одна строка. Вложения тоже занимают контекст. */
function contextSection(snap: Snapshot, w: Columns): Line[] {
  const attachments =
    snap.attachments > 0 ? [item(extra(`вложений: ${snap.attachments}`))] : [];
  if (snap.context.kind !== "bounded")
    return [
      ...sectionHead("КОНТЕКСТ"),
      item(...contextBar(snap.context, 6 as Columns, "bare")),
      ...attachments,
    ];
  const bar = contextBar(
    snap.context,
    columnsOr(w - ITEM_INDENT * 2, 6),
    "bare",
  );
  const caption = bar
    .slice(1)
    .map((span, i) => (i === 0 ? muted(span.text.trimStart()) : span));
  return [
    ...sectionHead("КОНТЕКСТ"),
    item(bar[0]!),
    item(...caption),
    ...attachments,
  ];
}

function modelSection(snap: Snapshot, w: Columns): Line[] {
  const think =
    snap.think !== "off"
      ? [item(extra(`рассуждения: ${thinkText[snap.think]}`))]
      : [];
  return [
    ...sectionHead("МОДЕЛЬ"),
    ...wrappedItem("", snap.model, "plain", w, TITLE_LINES),
    ...think,
  ];
}

/** Папка из side-panel.ts: первые `count` записей, подпапки с «/», остальное одной строкой. */
function folderSection(view: FolderView, w: Columns): Line[] {
  const { folder, listing } = view;
  const head = (note: string): Line[] => sectionHead(folder.name, note);
  if (listing.kind === "missing")
    return [...head(""), item(muted(`нет папки ${folder.path}/`))];
  const { entries } = listing;
  const shown = entries.slice(0, folder.count);
  const empty = entries.length === 0 ? [item(muted("пусто"))] : [];
  const rows = shown.flatMap((entry) =>
    wrappedItem(
      "· ",
      entry.isDir ? `${entry.name}/` : entry.name,
      entry.isDir ? "accent" : "plain",
      w,
      TITLE_LINES,
    ),
  );
  const more =
    entries.length > shown.length
      ? [item(muted(`… ещё ${entries.length - shown.length}`))]
      : [];
  return [...head(`(${entries.length})`), ...empty, ...rows, ...more];
}

// ── Запросы к моделям ──────────────────────────────────────────────────────

/** 0.8с, 14с, 1м05с: сколько шёл или идёт запрос. */
export function duration(ms: number): string {
  const seconds = Math.max(0, ms) / 1000;
  if (seconds < 10) return `${seconds.toFixed(1)}с`;
  if (seconds < 60) return `${Math.round(seconds)}с`;
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}м${String(whole % 60).padStart(2, "0")}с`;
}

/** Прочитано→написано; у облака ещё цена. */
function usageText(read: number, wrote: number, costUsd: number): string {
  const money =
    costUsd > 0 ? ` · $${costUsd.toFixed(costUsd < 0.01 ? 3 : 2)}` : "";
  return `${tokens(read)}→${tokens(wrote)}${money}`;
}

const placeMark = (place: QueueItem["place"]): string =>
  place === "cloud" ? "☁ " : "";

/** Значок и тон состояния: ждёт ◌, пишет ●, готово ✓, отменён ✗, ошибка ✗. */
function stateMark(state: QueueItem["state"]): Span {
  switch (state.kind) {
    case "waiting":
      return warn("◌ ");
    case "writing":
      return good("● ");
    case "done":
      return muted("✓ ");
    case "aborted":
      return muted("✗ ");
    case "failed":
      return bad("✗ ");
  }
}

/** Что делает идущий запрос словами: ждёт ответа модели или пишет. */
const activeWord = (state: QueueItem["state"]): string =>
  state.kind === "waiting" ? "ждёт" : "пишет";

/** Строка с текстом слева и временем справа; длинный текст обрезается, время остаётся. */
function rowWithTime(left: Line, time: Span, w: Columns): Line {
  const room = columnsOr(w - ITEM_INDENT - [...time.text].length - 1, 4);
  const cut = fit(left, room);
  const gap = Math.max(1, w - ITEM_INDENT - width(cut) - [...time.text].length);
  return item(...cut, plain(" ".repeat(gap)), time);
}

/** Идущий запрос: слой и время, под ним модель, состояние и токены. */
function activeRows(request: QueueItem, now: number, w: Columns): Line[] {
  const head = rowWithTime(
    [stateMark(request.state), strong(request.layer)],
    warn(duration(now - request.startedAt)),
    w,
  );
  // Сколько прочитано, Ollama говорит только в конце: пока модель пишет, виден счёт написанного.
  const usage =
    request.state.kind === "writing" ? ` ${tokens(request.wrote)}` : "";
  const detail = item(
    plain("  "),
    muted(`${placeMark(request.place)}${request.model} · `),
    request.state.kind === "waiting"
      ? warn(activeWord(request.state))
      : good(activeWord(request.state)),
    muted(usage),
  );
  return [head, detail];
}

/** Завершённый запрос: слой и сколько шёл, под ним модель и токены или почему не вышло. */
function finishedRows(request: QueueItem, w: Columns): Line[] {
  const { state } = request;
  const ended =
    state.kind === "done" || state.kind === "aborted" || state.kind === "failed"
      ? state.endedAt
      : request.startedAt;
  const head = rowWithTime(
    [stateMark(state), plain(request.layer)],
    muted(duration(ended - request.startedAt)),
    w,
  );
  const outcome =
    state.kind === "aborted"
      ? "отменён"
      : state.kind === "failed"
        ? state.reason
        : usageText(request.read, request.wrote, request.costUsd);
  const detail = item(
    plain("  "),
    muted(`${placeMark(request.place)}${request.model} · `),
    state.kind === "failed" ? bad(outcome) : muted(outcome),
  );
  return [head, detail];
}

function totalRow(total: QueueTotal): Line {
  return item(
    muted(`${placeMark(total.place)}${total.model} ×${total.requests} `),
    plain(usageText(total.read, total.wrote, total.costUsd)),
  );
}

/** Очередь этого чата: от прошлого запуска или когда чата нет — пусто. */
function liveQueue(
  stored: StoredQueue,
  snap: Snapshot,
  presence: Presence,
): RequestQueue | null {
  if (stored.kind !== "ok") return null;
  const { queue } = stored;
  return queue.pid === snap.pid
    ? { ...queue, active: presence === "live" ? queue.active : [] }
    : null;
}

/** Запросы к моделям: идущие, последние `count` завершённых и итог по моделям за сессию. */
function requestsSection(
  stored: StoredQueue,
  snap: Snapshot,
  presence: Presence,
  count: Ordinal,
  now: number,
  w: Columns,
): Line[] {
  const queue = liveQueue(stored, snap, presence);
  const broken =
    stored.kind === "broken" ? [item(bad("requests.json не разобрать"))] : [];
  if (queue === null)
    return [...sectionHead("ЗАПРОСЫ"), ...broken, item(muted("пока не было"))];
  const active = queue.active.flatMap((r) => activeRows(r, now, w));
  const finished = queue.finished
    .slice(0, count)
    .flatMap((r) => finishedRows(r, w));
  const idle =
    queue.active.length === 0 ? [item(muted("сейчас ничего не идёт"))] : [];
  const totals =
    queue.totals.length > 0
      ? [item(muted("за сессию:")), ...queue.totals.map(totalRow)]
      : [];
  const note = queue.active.length > 0 ? `(${queue.active.length})` : "";
  return [
    ...sectionHead("ЗАПРОСЫ", note),
    ...active,
    ...idle,
    ...finished,
    ...totals,
  ];
}

function presenceLine(presence: Presence, session: Snapshot["session"]): Line {
  if (presence === "vanished") return [bad("○ wb пропал без /quit")];
  if (presence === "closed") return [bad("○ wb закрыт")];
  const answering = session.kind === "open" && session.answering;
  return answering ? [warn("● отвечает…")] : [good("● ждёт вопроса")];
}

/** Выключенный блок ничего не даёт; включённый — свои строки со своими настройками. */
const when = <O extends object>(
  block: Toggle<O>,
  render: (options: O) => Line[],
): Line[] => (block.kind === "shown" ? render(block) : []);

/** Что панель знает кроме снимка: очередь запросов, жив ли чат и который час. */
interface PanelMoment {
  readonly queue: StoredQueue;
  readonly presence: Presence;
  readonly now: number;
}

/** Один блок из настроек → строки; выключенный блок ничего не даёт. */
function blockSection(
  block: BlockName,
  layout: PanelLayout,
  snap: Snapshot,
  note: NoteView | null,
  moment: PanelMoment,
  w: Columns,
): Line[] {
  switch (block) {
    case "project":
      return when(layout.project, (o) => projectSection(snap.project, o.goal));
    case "note":
      return when(layout.note, () => noteSection(note));
    case "notes":
      return when(layout.notes, (o) => notesSection(o.count, snap, note));
    case "skills":
      return when(layout.skills, (o) =>
        skillsSection(snap.skills, o.descriptions, w),
      );
    case "context":
      return when(layout.context, () => contextSection(snap, w));
    case "model":
      return when(layout.model, () => modelSection(snap, w));
    case "requests":
      return when(layout.requests, (o) =>
        requestsSection(
          moment.queue,
          snap,
          moment.presence,
          o.count,
          moment.now,
          w,
        ),
      );
  }
}

/** Если содержимое папки не прочитано (например, в тесте), папка показывается пустой. */
const NOT_READ: FolderListing = { kind: "listed", entries: [] };

/** Заголовок раздела места в панели: им строка «не влезло» называет, что не показано. */
const SLOT_TITLES: Readonly<Record<BlockName, string>> = {
  project: "ПРОЕКТ",
  note: "КОНСПЕКТ",
  notes: "КОНСПЕКТЫ",
  skills: "НАВЫКИ",
  context: "КОНТЕКСТ",
  model: "МОДЕЛЬ",
  requests: "ЗАПРОСЫ",
};

interface Section {
  readonly title: string;
  readonly lines: readonly Line[];
}

/**
 * Разделы, которые влезают в `rows` строк. Не влезло — сначала навыки теряют описания, потом
 * разделы снизу заменяются строкой о том, что не показано: молча обрезанный низ панели выглядит
 * как пропавший блок.
 */
function fitSections(
  render: (layout: PanelLayout) => readonly Section[],
  layout: PanelLayout,
  rows: number,
): Line[] {
  const all = render(layout);
  const total = (sections: readonly Section[]): number =>
    sections.reduce((n, section) => n + section.lines.length, 0);
  if (total(all) <= rows) return all.flatMap((section) => section.lines);
  const terse =
    layout.skills.kind === "shown" && layout.skills.descriptions
      ? render({ ...layout, skills: { kind: "shown", descriptions: false } })
      : all;
  if (total(terse) <= rows) return terse.flatMap((section) => section.lines);
  const shown: Section[] = [];
  let used = 2; // пустая строка и строка «не влезло»
  for (const section of terse) {
    if (used + section.lines.length > rows) break;
    shown.push(section);
    used += section.lines.length;
  }
  const hidden = terse
    .slice(shown.length)
    .filter((section) => section.lines.length > 0)
    .map((section) => section.title);
  return [
    ...shown.flatMap((section) => section.lines),
    [],
    [warn(`↓ не влезло: ${hidden.join(", ")}`)],
  ];
}

function snapshotPanel(
  snap: Snapshot,
  presence: Presence,
  layout: PanelLayout,
  setup: PanelSetup,
  rows: number,
  w: Columns,
): Line[] {
  const { folders } = setup;
  const moment: PanelMoment = {
    queue: setup.queue ?? { kind: "missing" },
    presence,
    now: setup.now ?? Date.now(),
  };
  const note = currentNote(snap.notes);
  const listing = (folder: Folder): FolderListing =>
    folders.find((view) => view.folder.path === folder.path)?.listing ??
    NOT_READ;
  const render = (shape: PanelLayout): Section[] =>
    shape.order.map((slot) =>
      slot.kind === "block"
        ? {
            title: SLOT_TITLES[slot.block],
            lines: blockSection(slot.block, shape, snap, note, moment, w),
          }
        : {
            title: slot.folder.name,
            lines: folderSection(
              { folder: slot.folder, listing: listing(slot.folder) },
              w,
            ),
          },
    );
  const status = when(layout.status, () => [
    [],
    [muted("─".repeat(w))],
    presenceLine(presence, snap.session),
    [muted(`обновлено ${clock(snap.at)}`)],
  ]);
  const body = fitSections(render, layout, rows - status.length);
  return [...body, ...status];
}

/** Если файл настроек не разобрать, панель берёт настройки по умолчанию и показывает причину внизу. */
function layoutProblem(source: LayoutSource, w: Columns): Line[] {
  if (source.kind !== "broken") return [];
  const reason = wrapWords(source.reason, w, 6 as Ordinal).map((row): Line => [
    muted(row),
  ]);
  return [[], [bad("side-panel.ts не разобрать:")], ...reason];
}

/** Что панель рисует кроме снимка чата: настройки и содержимое их папок. */
export interface PanelSetup {
  readonly source: LayoutSource;
  readonly folders: readonly FolderView[];
  /** Заголовок, когда side-panel.ts его не задаёт: заголовок предмета. */
  readonly title?: string;
  /** Очередь запросов к моделям из data/requests.json; нет — блок «Запросы» пуст. */
  readonly queue?: StoredQueue;
  /** Который час, мс: от него считается, сколько идёт запрос. Нет — сейчас. */
  readonly now?: number;
  /** Высота окна панели в строках; нет — без предела. Не влезает — панель говорит, что не показано. */
  readonly rows?: number;
}

/** Боковая панель для сплита Ghostty. Блоки, папки и порядок — из side-panel.ts. Ни одна строка не шире `columns`. */
export function sidePanel(
  view: PanelView,
  columns: Columns,
  setup: PanelSetup = { source: { kind: "default" }, folders: [] },
): Block {
  const w = columnsOr(columns, 16);
  const layout = layoutOf(setup.source);
  const title = layout.title ?? labelOr(setup.title ?? "", "Мастерская");
  const top: Line[] = [[strong(title)], [muted("─".repeat(w))]];
  const problem = layoutProblem(setup.source, w);
  const rows = (setup.rows ?? Infinity) - top.length - problem.length;
  const body = panelBody(view, layout, setup, rows, w);
  return [...top, ...body, ...problem].map((l) => fit(l, w));
}

function panelBody(
  view: PanelView,
  layout: PanelLayout,
  setup: PanelSetup,
  rows: number,
  w: Columns,
): Line[] {
  switch (view.kind) {
    case "missing":
      return [
        [],
        [muted("wb ещё не запускался.")],
        [muted("Запустите wb в соседней")],
        [muted("панели.")],
      ];
    case "broken":
      return [
        [],
        [bad("data/side.json не разобрать:")],
        [muted(view.reason)],
        [],
        [muted("Перезапустите wb — он")],
        [muted("перепишет файл.")],
      ];
    case "snapshot":
      return snapshotPanel(
        view.snapshot,
        view.presence,
        layout,
        setup,
        rows,
        w,
      );
  }
}

/** Список конспектов для /notes. Пустой список — отдельный случай, а не «цикл по нулю элементов». */
export function notesList(
  snap: Snapshot,
  when: (at: Instant) => string,
): Block {
  const dir = notesDir(snap.project);
  const items = nonEmpty(snap.notes.items);
  if (items === null)
    return [[muted(`в ${dir} конспектов нет — /save new <имя>`)]];
  const current = currentNote(snap.notes);
  return [
    [muted(`конспекты в ${dir}`)],
    ...items.map((n, i): Line => [
      plain("  "),
      strong(`${i + 1}.`),
      plain(` ${n.title} `),
      muted(`· ходов: ${n.turns} · изменён ${when(n.changed)}`),
      ...(current?.ordinal === i + 1 ? [good(" ● текущий")] : []),
    ]),
    [
      muted(
        "/open <номер> — продолжить конспект, /save <номер> — дописать в него этот разговор",
      ),
    ],
  ];
}

export interface SkillRow {
  readonly name: Label;
  readonly description: string;
  readonly tokens: Count;
  readonly active: boolean;
}

/** Список навыков для /skill. Принимает только непустой список: «навыков нет» — забота вызывающего. */
export function skillsList(rows: NonEmptyArray<SkillRow>): Block {
  return [
    ...rows.map((sk): Line => [
      plain("  "),
      sk.active ? good("●") : muted("○"),
      plain(" "),
      strong(sk.name),
      muted(` — ${sk.description} · ≈${sk.tokens} ток.`),
    ]),
    [
      muted(
        "/skill <имя> — включить, /skill off <имя> — выключить. Модель включает подходящие навыки и сама.",
      ),
    ],
  ];
}

export interface HitRow {
  readonly cite: string;
  readonly score: number;
  readonly text: string;
}

/** Результаты /search: номер, источник, похожесть и начало фрагмента. */
export function searchHits(
  hits: NonEmptyArray<HitRow>,
  numbered: boolean,
  previewChars = 300,
): Block {
  return hits.flatMap((hit, i): Line[] => {
    const flat = hit.text.replace(/\s+/g, " ");
    const preview =
      flat.length > previewChars ? `${flat.slice(0, previewChars)}…` : flat;
    return [
      [
        ...(numbered ? [strong(`[${i + 1}] `)] : []),
        accent(hit.cite),
        muted(` ${hit.score.toFixed(2)}`),
      ],
      [plain(`  ${preview}`)],
    ];
  });
}

/** Строка о новом вложении: картинка, файл (с подсказкой, если обрезан) или фрагмент из /search. */
export function attachmentLine(attachment: Attachment): Line {
  if (attachment.kind === "image")
    return [
      extra(
        `  + 🖼  ${basename(attachment.path)} (${Math.round(attachment.bytes / 1024)} КБ)`,
      ),
    ];
  const { origin } = attachment;
  if (origin.kind === "hit")
    return [extra(`  + 📚 [${origin.n}] ${attachment.path}`)];
  const tip = origin.isCut
    ? " — обрезан; положите файл в library/ и выполните /index, чтобы искать по нему целиком"
    : "";
  return [
    extra(
      `  + 📄 ${basename(attachment.path)} (${origin.totalChars} символов${tip})`,
    ),
  ];
}
