/**
 * Прежний курс, когда ученик начинает новую программу: программа, уроки, прогресс и разговоры вместе
 * уходят в course/archive/<дата>.
 *
 * Зачем: уроки стоили времени и денег, а в журналах записаны ошибки ученика. Ничего не удаляется, и
 * вернуть курс можно, переложив файлы обратно.
 */
import { mkdir, readdir, rename } from "node:fs/promises";
import { basename, join } from "node:path";

import type { CourseFiles } from "./course.js";
import { nullIfMissing } from "./files.js";

const listNames = async (folder: string): Promise<readonly string[]> =>
  (await readdir(folder).catch(nullIfMissing)) ?? [];

/** Два курса за день не должны лечь в одну папку. */
function chooseFolder(day: string, taken: readonly string[]): string {
  let folder = day;
  for (let copy = 2; taken.includes(folder); copy++) folder = `${day}-${copy}`;
  return folder;
}

/** Возвращает папку архива. `day` — YYYY-MM-DD. */
export async function archiveCourse(
  { courseDir, progressFile, journalDir }: CourseFiles,
  day: string,
): Promise<string> {
  const archiveDir = join(courseDir, "archive");
  const folder = join(
    archiveDir,
    chooseFolder(day, await listNames(archiveDir)),
  );
  await mkdir(folder, { recursive: true });
  // Программа последней: если переезд прервётся, курс ещё виден и «да» можно повторить.
  const parts = [
    join(courseDir, "lessons"),
    journalDir,
    progressFile,
    join(courseDir, "program.json"),
  ];
  for (const part of parts)
    await rename(part, join(folder, basename(part))).catch(nullIfMissing);
  return folder;
}
