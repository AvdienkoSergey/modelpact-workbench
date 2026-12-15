/**
 * Какие инструменты дать модели в этом ходе: только похожие на вопрос, а не все два десятка.
 *
 * Зачем: описания инструментов — три четверти инструкции (~2,5k токенов из 3,4k у мастерской).
 * Каждое лишнее описание — ещё один повод для 12B-модели отвлечься: вызвать не тот калькулятор
 * или не вызвать нужный. Точность важнее скорости, поэтому набор подбирается под каждый вопрос,
 * хотя смена набора заставляет Ollama перечитать инструкцию и историю.
 *
 * Как: описание каждого инструмента и вопрос переводятся в векторы (bge-m3), берутся самые похожие.
 * Короткое продолжение («а если 12 В?») само на калькулятор не похоже, поэтому вопрос сравнивается
 * и с прошлым вопросом человека, а инструменты, вызванные в прошлом ходе, остаются. Здесь только
 * чистые функции: векторы считает и сессию переоткрывает вызывающий.
 */

/** Инструмент и вектор его описания. */
export interface ToolVector {
  readonly name: string;
  readonly vector: Float32Array;
}

/** Похожесть инструмента на вопрос: скалярное произведение нормированных векторов. */
export interface ToolScore {
  readonly name: string;
  readonly score: number;
}

/** Текст инструмента для эмбеддинга: имя и описание. */
export const describeToolForSearch = (tool: {
  readonly name: string;
  readonly description: string;
}): string => `${tool.name}: ${tool.description}`;

const dot = (a: Float32Array, b: Float32Array): number => {
  let sum = 0;
  for (let i = 0; i < a.length; i++) sum += a[i]! * (b[i] ?? 0);
  return sum;
};

/** Похожесть каждого инструмента на самый близкий из запросов (вопрос и прошлый вопрос). */
export function scoreTools(
  queries: readonly Float32Array[],
  tools: readonly ToolVector[],
): ToolScore[] {
  return tools.map(({ name, vector }) => {
    const scores = queries.map((query) => dot(query, vector));
    return { name, score: Math.max(-1, ...scores) };
  });
}

/** Группа инструментов и сколько самых похожих из неё взять. */
export interface ToolGroupScores {
  readonly scores: readonly ToolScore[];
  readonly count: number;
}

/** Что решает набор хода. */
export interface ToolPickInput {
  /**
   * Группы порознь (предмет и ядро): так калькуляторы есть в каждом ходе, даже если вопрос
   * больше похож на поиск по библиотеке, — а без калькулятора модель считает в уме.
   */
  readonly groups: readonly ToolGroupScores[];
  /** Инструменты, вызванные в прошлом ходе: продолжение разговора их не теряет. */
  readonly recent: readonly string[];
  /** Инструменты, нужные по слову человека (просьба записать файл). */
  readonly required: readonly string[];
  /** Все инструменты по порядку: набор хода идёт в том же порядке. */
  readonly order: readonly string[];
}

/** Самые похожие инструменты группы. */
const findTop = (group: ToolGroupScores): string[] =>
  [...group.scores]
    .sort((a, b) => b.score - a.score)
    .slice(0, group.count)
    .map((tool) => tool.name);

/** Имена инструментов хода: самые похожие из каждой группы, недавние и обязательные, без повторов. */
export function pickToolNames(input: ToolPickInput): string[] {
  const top = input.groups.flatMap(findTop);
  const wanted = new Set([...top, ...input.recent, ...input.required]);
  return input.order.filter((name) => wanted.has(name));
}

/** Тот же набор, что уже открыт: сессию переоткрывать не нужно. */
export const isSameToolSet = (
  a: readonly string[],
  b: readonly string[],
): boolean => a.length === b.length && a.every((name) => b.includes(name));
