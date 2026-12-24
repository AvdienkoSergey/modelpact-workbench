/**
 * Книги, которые предмет знает заранее: полное название и роль в учёбе.
 *
 * Зачем: в PDF названия часто нет (или там серия), а роль книги — теория, закрепление или практика —
 * задаёт книга, а не модель. Какие это книги, знает предмет (для электроники — Ландсберг, Парселл,
 * Платт…), а ядро работает с любой библиотекой.
 */

/** Чему служит книга в программе курса. */
export type BookRole = "теория" | "закрепление" | "практика";

export interface KnownBook {
  /** Первое слово имени файла: platt, landsberg… */
  readonly id: string;
  /** «Платт, «Электроника для начинающих», 3-е изд. (2024)»: на экран идёт часть до «, «». */
  readonly title: string;
  readonly role: BookRole;
}

/** Что предмет говорит о своей библиотеке. */
export interface SubjectLibrary {
  /** «электронике»: «курс по электронике». Пусто — без темы. */
  readonly topic: string;
  readonly books: readonly KnownBook[];
  /** Какой бывает лабораторная: «начальный уровень, до 12 В, что измерить мультиметром». */
  readonly labRule: string;
}

export const NO_LIBRARY: SubjectLibrary = {
  topic: "",
  books: [],
  labRule: "начальный уровень, что сделать и что увидеть",
};

export const findKnownBook = (
  library: SubjectLibrary,
  id: string,
): KnownBook | undefined => library.books.find((book) => book.id === id);

/** Короткое имя книги для экрана: часть названия до «, «» — «Платт». */
export const shortTitle = (title: string): string => title.split(", «")[0]!;
