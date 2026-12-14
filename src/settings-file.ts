/**
 * Файл настроек, который человек пишет на TypeScript (`side-panel.ts`, `quality.ts`): его export default.
 *
 * Зачем: редактор подсказывает, `tsc` ловит опечатки, но файл всё равно правят руками —
 * поэтому вызывающий разбирает то, что пришло. Этот модуль только достаёт экспорт или говорит, почему не вышло.
 *
 * Как: tsx импортирует файл заново после каждого изменения (в URL время изменения), так что
 * правка видна сразу. Если мастерская (WB_HOME) не в пакете с "type": "module", tsx грузит
 * файл как CommonJS, и экспорт лежит на уровень глубже.
 */
import { statSync } from "node:fs";
import { pathToFileURL } from "node:url";

import { tsImport } from "tsx/esm/api";

import { describeError } from "./errors.js";
import { fail, ok, type Result } from "./ui/refine.js";

export type SettingsExport =
  | { readonly kind: "missing" }
  | { readonly kind: "exported"; readonly value: unknown }
  | { readonly kind: "broken"; readonly reason: string };

const isMissingFile = (error: unknown): boolean =>
  typeof error === "object" &&
  error !== null &&
  "code" in error &&
  error.code === "ENOENT";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

/** `{ default }` или `{ default: { __esModule, default } }` для CommonJS. */
function readDefaultExport(module: unknown, wrapper: string): Result<unknown> {
  const outer = isRecord(module) ? module.default : undefined;
  const value =
    isRecord(outer) && outer.__esModule === true ? outer.default : outer;
  return value === undefined
    ? fail(
        `нет export default — оберните настройку в export default ${wrapper}({ … })`,
      )
    : ok(value);
}

/** export default файла `file`; `wrapper` — имя define-функции для текста ошибки. */
export async function importSettings(
  file: string,
  wrapper: string,
): Promise<SettingsExport> {
  let changed: number;
  try {
    changed = statSync(file).mtimeMs;
  } catch (error) {
    return isMissingFile(error)
      ? { kind: "missing" }
      : { kind: "broken", reason: describeError(error) };
  }
  let module: unknown;
  try {
    module = await tsImport(
      `${pathToFileURL(file).href}?v=${changed}`,
      import.meta.url,
    );
  } catch (error) {
    return { kind: "broken", reason: `не загрузить: ${describeError(error)}` };
  }
  const exported = readDefaultExport(module, wrapper);
  return exported.ok
    ? { kind: "exported", value: exported.value }
    : { kind: "broken", reason: exported.error };
}
