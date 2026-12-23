/**
 * modelpact-workbench: мастерская в терминале на локальной модели Ollama — чат, библиотека книг,
 * конспекты, проекты, проверка ответов. Тема (электроника, химия, музыка) подключается предметом.
 *
 * Здесь только то, что можно загрузить до настроек: запуск и типы предмета. Остальное ядро
 * (defineTool, config, проверка ответов) берётся по подпутям `modelpact-workbench/<путь>.js`
 * изнутри предмета — к этому моменту runWorkbench уже задал переменные окружения.
 */
import { resolve } from "node:path";

import { splitHomeOption } from "./home-option.js";
import type { Subject } from "./subject.js";

export type {
  QuantityRules,
  UnitSpelling,
  KnownQuantity,
} from "./chat/check.js";
export type { ReviewerBrief } from "./chat/review.js";
export type { BookRole, KnownBook, SubjectLibrary } from "./kb/catalog.js";
export type { ModelCheckSet } from "./model-check/cases.js";
export type { QualityConfig } from "./quality/schema.js";
export type { ToolContext, ToolSpec } from "./tools/define.js";
export type { HelpSection, HelpRow } from "./ui/help.js";
export type { SidePanelConfig } from "./ui/panel-schema.js";
export type {
  DoctorLine,
  DoctorSection,
  ProjectNoun,
  Subject,
  SubjectCommand,
  SubjectCommandContext,
  SubjectMessage,
  SubjectProject,
  SubjectReply,
  SubjectTurn,
} from "./subject.js";
export { defineSubject } from "./subject.js";

/** Как запустить приложение на ядре. */
export interface WorkbenchLaunch {
  /** Папка приложения: package.json, node_modules и по умолчанию library/, journal/, projects/. */
  readonly root: string;
  /** Скрипт запуска (`bin/wb.js`): им открываются боковая панель и окно Ghostty. */
  readonly entry: string;
  /** Загружает предмет. Функция, а не значение: предмет читает настройки, их можно грузить только после env. */
  readonly subject: () => Promise<Subject>;
  /** Аргументы командной строки без node и скрипта. */
  readonly argv: readonly string[];
}

/**
 * SQLite встроен в Node (node:sqlite), но помечен экспериментальным и на каждом запуске печатает
 * предупреждение. Прячем только его, остальные остаются.
 */
function silenceSqliteWarning(): void {
  const originalEmit = process.emitWarning.bind(process);
  process.emitWarning = (warning: string | Error, ...rest: unknown[]) => {
    const text = typeof warning === "string" ? warning : warning.message;
    if (/SQLite/i.test(text)) return;
    (originalEmit as (...args: unknown[]) => void)(warning, ...rest);
  };
}

/**
 * Запускает мастерскую и возвращает код выхода.
 * Переменные окружения задаются до загрузки ядра: config.ts читает их один раз при загрузке.
 */
export async function runWorkbench(launch: WorkbenchLaunch): Promise<number> {
  silenceSqliteWarning();

  // `--home` работает как WB_HOME на один запуск.
  const { home, rest } = splitHomeOption(launch.argv);
  if (home !== null) process.env.WB_HOME = home;
  process.env.WB_APP_ROOT = resolve(launch.root);
  process.env.WB_APP_ENTRY = resolve(launch.entry);

  const { main } = await import("./cli.js");
  const subject = await launch.subject();
  return main([...rest], subject);
}
