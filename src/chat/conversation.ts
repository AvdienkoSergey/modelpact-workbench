/**
 * Разговор: от `Workbench.start()` до следующего (/open, /new, /project, /compact).
 *
 * Зачем: фоновая проверка ответа возвращается через десятки секунд, когда человек мог уже открыть
 * другой конспект. Её результат относится к разговору, в котором был ответ, а не к тому, что открыто
 * сейчас. Ответ называется парой «разговор + номер в его истории»: номера в разных разговорах
 * совпадают, сами разговоры — нет.
 *
 * Как: разговор помнит, в какой ход какого конспекта легло каждое сохранённое сообщение. По этому
 * месту запоздавшая пометка дописывается в файл, когда разговор уже сменился.
 */

/** Ход конспекта, в который сохранено сообщение: файл и номер хода в нём. */
export interface NotePlace {
  readonly path: string;
  readonly n: number;
}

export class Conversation {
  readonly #places = new Map<number, NotePlace>();

  /** Сообщения истории с номера `first` легли в конспект `path` ходами `turns` (по одному на сообщение). */
  placeSaved(first: number, path: string, turns: readonly number[]): void {
    for (const [i, n] of turns.entries())
      this.#places.set(first + i, { path, n });
  }

  /** Где в конспекте лежит сообщение истории; null — его ещё не сохраняли. */
  findPlace(index: number): NotePlace | null {
    return this.#places.get(index) ?? null;
  }
}
