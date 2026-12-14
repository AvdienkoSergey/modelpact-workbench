/**
 * Схема на экране: читает PNG и превращает его в команду терминала.
 *
 * Зачем: это сторона схем в показе картинки; сам протокол картинок и проверка, умеет ли терминал
 * их показывать, — в src/core/ui/image.ts.
 */
import { readFile } from "node:fs/promises";

import {
  encodeKittyImage,
  fitImageColumns,
  type ImageSize,
} from "../ui/image.js";
import type { PngPath } from "./render.js";

export {
  describeImageSupport,
  detectImageSupport,
  encodeKittyImage,
  fitImageColumns,
  readPngWidth,
  type ImageSize,
  type ImageSupport,
} from "../ui/image.js";

export async function readImageForTerminal(
  path: PngPath,
  terminalColumns: number,
  size: ImageSize,
): Promise<string> {
  const png = await readFile(path);
  const columns = fitImageColumns(png, terminalColumns, size);
  const escape = encodeKittyImage(png, columns);
  return `${escape}\n`;
}
