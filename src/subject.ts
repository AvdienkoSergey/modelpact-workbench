/**
 * Предмет мастерской: всё, что ядру нужно знать о теме, которой оно учит.
 *
 * Зачем: ядро (чат, библиотека, конспекты, проекты, боковая панель) не зависит от темы. Предмет
 * (электроника, базы данных…) подключается в точке входа приложения: оно передаёт загрузчик
 * предмета в `runWorkbench`. Предмет импортирует ядро, но не наоборот.
 */
import type { QuantityRules } from "./chat/check.js";
import type { CourseLab } from "./course/course.js";
import type { PracticeHints } from "./course/show-step.js";
import type { ReviewerBrief } from "./chat/review.js";
import { NO_LIBRARY, type SubjectLibrary } from "./kb/catalog.js";
import type { ModelCheckSet } from "./model-check/cases.js";
import type { ToolContext, ToolSpec } from "./tools/define.js";
import type { HelpSection } from "./ui/help.js";

/** Что чат даёт командам предмета: текущий проект, вывод на экран, картинки, открыть файл. */
export interface SubjectCommandContext {
  readonly currentProject: () => string | null;
  readonly note: (text: string) => void;
  readonly warn: (text: string) => void;
  readonly success: (text: string) => void;
  readonly showImage: ToolContext["showImage"];
  /** Открыть файл в программе по умолчанию (PDF — в Preview, .kicad_sch — в KiCad). */
  readonly openFile: (path: string) => Promise<void>;
  /**
   * Человек сам выполнил команду предмета (`/sql …`): наставник открытого урока увидит её и результат.
   * Возвращает, что сказать об этом человеку, или null.
   */
  readonly recordRun: (
    command: string,
    output: string,
  ) => Promise<string | null>;
}

/** Строка раздела предмета в `wb doctor`: ✓ есть, ! чего-то не хватает, · к сведению. */
export interface DoctorLine {
  readonly mark: "ok" | "warn" | "info";
  readonly text: string;
  /** Что сделать: команда для этой ОС. */
  readonly fix?: string;
}

export interface DoctorSection {
  readonly title: string;
  readonly lines: readonly DoctorLine[];
}

/** Сообщение разговора словами: без фрагментов книг и правил, которые ядро дописывает к вопросу. */
export interface SubjectMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

/** Реплика человека, на которую предмет может ответить сам. */
export interface SubjectTurn {
  readonly question: string;
  /** Весь открытый разговор до этой реплики, включая ответы обычной модели чата. */
  readonly history: readonly SubjectMessage[];
  /** Тексты файлов, приложенных к реплике. */
  readonly attachments: readonly string[];
  /** Показать, чего ждёт человек («sonnet читает ответ»): строка с секундами до ответа или следующего вызова. */
  readonly showWaiting: (label: string) => void;
  /** Срабатывает на Ctrl+C. */
  readonly signal: AbortSignal;
}

/** Ответ предмета в Markdown; `by` — кто отвечал («sonnet»), показывается под ответом. */
export interface SubjectReply {
  readonly text: string;
  readonly by: string;
}

/** Слэш-команда предмета: `/kicad аргументы` → run("аргументы"). */
export type SubjectCommand = (arg: string) => Promise<void> | void;

/** Как предмет называет проект в описаниях инструментов и подсказках. */
export interface ProjectNoun {
  /** «прототип»: что такое проект, в цели-заглушке «опишите, что должен делать прототип». */
  readonly one: string;
  /** «прототипа»: «Создать папку нового прототипа». */
  readonly of: string;
  /** «прототипов»: «Список проектов-прототипов». */
  readonly many: string;
}

export interface SubjectProject {
  readonly noun: ProjectNoun;
  /** README нового проекта с {{name}}, {{date}} (YYYY-MM-DD) и {{goal}}. */
  readonly template: string;
  /** Имя в подсказке «/project new <имя>, например …». */
  readonly example: string;
  /** Какие файлы лежат в проекте, для write_project_file: «код прошивки, список компонентов, заметки». */
  readonly files: string;
  /** Пример пути файла для read_project_file: «src/main.ino». */
  readonly sampleFile: string;
}

/** Курс по предмету. Всё необязательно: программу и уроки Claude составит и без этих полей. */
export interface SubjectCourse {
  /** Папка с program.json и lessons/, если курс лежит не в course/ мастерской. */
  readonly dir?: string;
  /** Правила наставника по предмету; без них — из названия темы, `library.labRule` и правил проверяющего. */
  readonly teacherRules?: string;
  /** Как ученику делать практику: «Запросы выполняйте командой /sql». */
  readonly hints?: PracticeHints;
  /** Опыты и проверки программой. С ними уроки пишут заранее, без них — Claude, когда ученик дошёл до темы. */
  readonly lab?: CourseLab;
}

export interface Subject {
  readonly id: string;
  /** Баннер чата и заголовок боковой панели по умолчанию: «⚡ Мастерская». */
  readonly title: string;
  /** Предметная часть системного промпта: кто такая модель и её правила по теме. Одно правило — одна строка. */
  readonly persona: string;
  /**
   * Правила модели (rules.md предмета, формат — в rules.ts): в инструкцию всегда или в ход по словам
   * вопроса. Правило с именем правила ядра заменяет его. Без файла — только правила ядра.
   */
  readonly rules?: string;
  /** Что сохраняет /squeeze: первые предложения промпта выжимки. */
  readonly summaryFocus: string;
  readonly project: SubjectProject;
  /** Как предмет пишет числа с единицами для проверки ответа: единицы, параметры калькуляторов, известные числа. */
  readonly quantities: QuantityRules;
  /** Что проверяющий ответов (/review, автопроверка) знает о теме: её название, опасные советы, частые ошибки. */
  readonly reviewer: ReviewerBrief;
  /** Правила схем темы для хода с «Нужна схема»: как рисовать её схемы. Без них — только общие правила Mermaid. */
  readonly diagramRules?: string;
  /** Книги, которые предмет знает (названия и роли в графе), тема графа, какой бывает лабораторная. */
  readonly library?: SubjectLibrary;
  /** Слова темы, после которых ответ стоит проверить облаком (GPIO, реле, литий); quality.ts может заменить список. */
  readonly reviewWords?: readonly string[];
  /** Свои инструменты предмета (калькуляторы); общие и обёртку добавляет ядро. */
  readonly tools: (ctx: ToolContext) => readonly ToolSpec[];
  /** Эталонные задания для `wb doctor --models`; без них проверяются только скорость и окно. */
  readonly modelCheck?: ModelCheckSet;
  /**
   * Ещё наборы для `wb bench --set <имя>`, кроме основного (`modelCheck`). Например контрольный:
   * вопросы, под которые правила не подгоняли, — по нему видно, обобщает ли харнес.
   */
  readonly benchSets?: Readonly<Record<string, ModelCheckSet>>;
  /** Свои слэш-команды предмета (/kicad); команда ядра с тем же именем важнее. */
  readonly commands?: (
    ctx: SubjectCommandContext,
  ) => Readonly<Record<string, SubjectCommand>>;
  /**
   * Ответить на реплику вместо модели чата (например, наставник открытого урока). Ответ входит в тот
   * же разговор: его видят следующие реплики, /save и /review. null — отвечает модель чата.
   */
  readonly respond?: (turn: SubjectTurn) => Promise<SubjectReply | null>;
  /** Курс: наставник ведёт по урокам. Без поля курс есть у каждого предмета с книгами, см. SubjectCourse. */
  readonly course?: SubjectCourse;
  /** Раздел /help про команды предмета. */
  readonly help?: HelpSection;
  /** Свои разделы `wb doctor`: программы, которые нужны предмету, и как их поставить на этой ОС. */
  readonly doctor?: () => Promise<readonly DoctorSection[]>;
}

/** Библиотека предмета; без неё ядро работает с любыми книгами без заранее известных ролей. */
export const libraryOf = (subject: Subject): SubjectLibrary =>
  subject.library ?? NO_LIBRARY;

/** Только проверяет форму типами; предмет — обычный объект. */
export const defineSubject = (subject: Subject): Subject => subject;

/** Заполняет {{ключ}} в шаблоне за один проход: значение с «{{…}}» повторно не заполняется. */
export function fillTemplate(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template.replace(
    /\{\{(\w+)\}\}/g,
    (whole, key: string) => values[key] ?? whole,
  );
}

/** Цель, которая пишется в README нового проекта, если человек её не дал. */
export const placeholderGoal = (noun: ProjectNoun): string =>
  `_(опишите, что должен делать ${noun.one})_`;
