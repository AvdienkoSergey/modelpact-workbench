/**
 * Фоновые задачи к ответам: автопроверка в облаке и всё, что потом пойдёт в фоне.
 *
 * Зачем: задача живёт дольше, чем разговор, в котором её запустили. Её результат должен лечь к своему
 * ответу (chat/conversation.ts), а не к тому, что открыто сейчас. Отменяются задачи пачкой: когда их
 * результату больше некуда лечь, и при выходе по Ctrl+C.
 *
 * Как: у каждой задачи свой AbortController и адрес — разговор и номер ответа в его истории.
 */
import type { Conversation } from "./conversation.js";

/** К какому ответу задача: разговор и номер ответа в его истории. */
export interface AnswerAddress {
  readonly conversation: Conversation;
  readonly index: number;
}

interface Job {
  readonly address: AnswerAddress;
  readonly stop: AbortController;
  readonly done: Promise<void>;
}

export class BackgroundJobs {
  readonly #jobs = new Set<Job>();

  /**
   * Запустить задачу к ответу. `run` сам сообщает о своих ошибках и не бросает: очередь только
   * ждёт и отменяет. Возвращает обещание конца задачи.
   */
  start(
    address: AnswerAddress,
    run: (signal: AbortSignal) => Promise<void>,
  ): Promise<void> {
    const stop = new AbortController();
    const running = run(stop.signal);
    const done = running.finally(() => this.#jobs.delete(job));
    const job: Job = { address, stop, done };
    this.#jobs.add(job);
    return done;
  }

  /** Сколько задач этого разговора ещё идёт. */
  countRunning(conversation: Conversation): number {
    return this.#listOf(conversation).length;
  }

  /** Дождаться задач разговора: их поправка должна уйти со следующим вопросом. */
  async settle(conversation: Conversation): Promise<void> {
    const running = this.#listOf(conversation).map((job) => job.done);
    await Promise.all(running);
  }

  /**
   * Разговор закончился: задачи к ответам, которые не легли ни в один конспект, отменяются —
   * их результату некуда лечь. Возвращает, сколько отменено.
   */
  abandonUnsaved(conversation: Conversation): number {
    const homeless = this.#listOf(conversation).filter(
      (job) => conversation.findPlace(job.address.index) === null,
    );
    for (const job of homeless) job.stop.abort();
    return homeless.length;
  }

  /** Сколько задач идёт во всех разговорах. */
  countAll(): number {
    return this.#jobs.size;
  }

  /** Дождаться всех задач (выход из мастерской). */
  async drain(): Promise<void> {
    const running = [...this.#jobs].map((job) => job.done);
    await Promise.all(running);
  }

  /** Отменить всё (Ctrl+C при выходе). */
  abortAll(): void {
    for (const job of this.#jobs) job.stop.abort();
  }

  #listOf(conversation: Conversation): Job[] {
    return [...this.#jobs].filter(
      (job) => job.address.conversation === conversation,
    );
  }
}
