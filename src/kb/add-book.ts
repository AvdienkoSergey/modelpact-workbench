/**
 * `wb add <pdf> [имя]`: книга в library/ под коротким латинским именем, скан — сначала через OCR.
 *
 * Зачем: положить файл руками в library/ легко, но тогда книга получает id по первому слову имени
 * («том»), а скан без текста молча индексируется пустым — поиск по нему ничего не находит.
 *
 * Как: имя файла → латиница через дефис (первое слово — id книги, см. bookId). Проверяем текстовый
 * слой; если текста мало — ocrmypdf пишет распознанную копию прямо в library/, а без ocrmypdf
 * печатаем, как его поставить, и ничего не копируем. Индекс и оглавление строит вызывающий.
 */
import { constants } from "node:fs";
import { copyFile, mkdir, rename, stat } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { basename, dirname, extname, resolve } from "node:path";

import { describeOcrInstall } from "../platform/advice.js";
import type { Command } from "../platform/command.js";
import type { Os } from "../platform/system.js";
import {
  isScanWithoutOcr,
  measureTextLayer,
  type TextLayer,
} from "./book-pages.js";
import { slug } from "./graph.js";
import { bookId } from "./toc.js";

/** Что нужно add извне: папки, чтение PDF, поиск и запуск ocrmypdf. В тестах — подделки. */
export interface AddBookDeps {
  readonly libraryDir: string;
  /** Куда уходит исходный скан, когда OCR заменяет файл, который уже лежит в library/. */
  readonly backupDir: string;
  readonly os: Os;
  readonly readPageTexts: (pdf: string) => Promise<string[]>;
  /** ocrmypdf с этими аргументами или null — не установлен. */
  readonly findOcr: (args: readonly string[]) => Command | null;
  readonly run: (command: Command) => Promise<unknown>;
  readonly say: (line: string) => void;
}

interface Refused {
  readonly kind: "refused";
  readonly reason: string;
}

export type AddBookOutcome =
  | {
      readonly kind: "added";
      readonly file: string;
      readonly id: string;
      readonly recognized: boolean;
      readonly layer: TextLayer;
    }
  /** manual — команда ocrmypdf для ручного запуска; null, когда скан уже в library/ (её вход уедет в backupDir). */
  | {
      readonly kind: "needs-ocr";
      readonly layer: TextLayer;
      readonly install: string;
      readonly manual: string | null;
    }
  | Refused;

/** Имя файла в library/: латиница через дефис, как `purcell-elektrichestvo-i-magnetizm.pdf`. */
export function libraryFileName(
  source: string,
  name: string | undefined,
): string {
  const base = name ?? basename(source, extname(source));
  const latin = slug(base).replace(/^-+|-+$/g, "");
  return `${latin === "" ? "book" : latin}.pdf`;
}

/** Аргументы ocrmypdf: русский и английский, текст распознаётся заново на всех страницах. */
export function ocrArgs(input: string, output: string, jobs: number): string[] {
  // --force-ocr: у сканов бывает текстовый слой на паре страниц (аннотация) — без флага ocrmypdf отказывается.
  return [
    "-l",
    "rus+eng",
    "--force-ocr",
    "--jobs",
    String(jobs),
    input,
    output,
  ];
}

const quoteArg = (arg: string): string =>
  /^[\w./+=-]+$/.test(arg) ? arg : `"${arg}"`;

export async function addBook(
  sourcePath: string,
  name: string | undefined,
  deps: AddBookDeps,
): Promise<AddBookOutcome> {
  const placed = await placeBook(sourcePath, name, deps.libraryDir);
  if (placed.kind === "refused") return placed;
  const pageTexts = await deps.readPageTexts(placed.source);
  const layer = measureTextLayer(pageTexts);
  if (isScanWithoutOcr(layer)) return recognizeScan(placed, layer, deps);
  if (!placed.inPlace) await copyInto(placed.source, placed.target);
  return added(placed.target, false, layer);
}

/** Откуда и куда; inPlace — книга уже лежит в library/ под этим именем. */
interface Placement {
  readonly kind: "placed";
  readonly source: string;
  readonly target: string;
  readonly inPlace: boolean;
}

async function placeBook(
  sourcePath: string,
  name: string | undefined,
  libraryDir: string,
): Promise<Placement | Refused> {
  const source = resolve(sourcePath);
  if (extname(source).toLowerCase() !== ".pdf")
    return { kind: "refused", reason: `${sourcePath}: нужен PDF` };
  const sourceExists = await exists(source);
  if (!sourceExists)
    return { kind: "refused", reason: `${sourcePath}: файла нет` };
  const target = resolve(libraryDir, libraryFileName(source, name));
  const inPlace = target === source;
  const taken = !inPlace && (await exists(target));
  if (taken)
    return {
      kind: "refused",
      reason: `${target} уже есть — дайте другое имя: wb add <pdf> <имя>`,
    };
  return { kind: "placed", source, target, inPlace };
}

/** Скан → ocrmypdf пишет копию с текстом в library/; без ocrmypdf — как его поставить. */
async function recognizeScan(
  placed: Placement,
  layer: TextLayer,
  deps: AddBookDeps,
): Promise<AddBookOutcome> {
  // Скан, который уже лежит в library/, сначала уезжает в backupDir: ocrmypdf не пишет поверх входа.
  const input = placed.inPlace
    ? resolve(deps.backupDir, basename(placed.source))
    : placed.source;
  const args = ocrArgs(input, placed.target, availableParallelism());
  const ocr = deps.findOcr(args);
  if (ocr === null) {
    const manual = placed.inPlace
      ? null
      : ["ocrmypdf", ...args].map(quoteArg).join(" ");
    return {
      kind: "needs-ocr",
      layer,
      install: describeOcrInstall(deps.os),
      manual,
    };
  }
  deps.say(
    `скан без текста (текст на ${layer.withText} из ${layer.total} страниц) — распознаю ocrmypdf, это несколько минут…`,
  );
  if (placed.inPlace) await moveInto(placed.source, input);
  await deps.run(ocr);
  if (placed.inPlace) deps.say(`исходный скан — ${input}`);
  return added(placed.target, true, layer);
}

const added = (
  file: string,
  recognized: boolean,
  layer: TextLayer,
): AddBookOutcome => ({
  kind: "added",
  file,
  id: bookId(file),
  recognized,
  layer,
});

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function copyInto(source: string, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  await copyFile(source, target, constants.COPYFILE_EXCL);
}

async function moveInto(source: string, target: string): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  await rename(source, target);
}
