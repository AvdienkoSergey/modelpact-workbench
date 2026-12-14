/**
 * Книги, которые предмет знает заранее: полное название и роль в графе знаний.
 *
 * Зачем: в PDF названия часто нет (или там серия), а роль книги — теория, закрепление или практика —
 * задаёт книга, а не модель: 12B-модель путает «теорию» и практику. Какие это книги, знает предмет
 * (для электроники — Ландсберг, Парселл, Платт…), а ядро работает с любой библиотекой.
 */
import type { Role } from "./graph.js";

/** Роль книги в графе: лабораторную выбирает модель, книге она не задаётся. */
export type BookRole = Exclude<Role, "лабораторная">;

export interface KnownBook {
  /** Первое слово имени файла: platt, landsberg… */
  readonly id: string;
  /** «Платт, «Электроника для начинающих», 3-е изд. (2024)»: в граф.md идёт часть до запятой. */
  readonly title: string;
  readonly role: BookRole;
}

/** Что предмет говорит о своей библиотеке и графе знаний. */
export interface SubjectLibrary {
  /** «электронике»: «учебный граф знаний по электронике». Пусто — без темы. */
  readonly topic: string;
  readonly books: readonly KnownBook[];
  /** Какой бывает лабораторная: «начальный уровень, до 12 В, что измерить мультиметром». */
  readonly labRule: string;
  /** Пример темы для /graph build и цели для /plan. */
  readonly topicExample: string;
  readonly goalExample: string;
}

export const NO_LIBRARY: SubjectLibrary = {
  topic: "",
  books: [],
  labRule: "начальный уровень, что сделать и что увидеть",
  topicExample: "основы темы",
  goalExample: "первый проект",
};

export const findKnownBook = (
  library: SubjectLibrary,
  id: string,
): KnownBook | undefined => library.books.find((book) => book.id === id);

/** Короткое имя книги для граф.md: часть названия до «, «» — «Платт». */
export const shortTitle = (title: string): string => title.split(", «")[0]!;
