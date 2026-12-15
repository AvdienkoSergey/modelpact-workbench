/**
 * Проверка ссылок текста модели по библиотеке: верные оставить, неверные заменить или убрать.
 *
 * Зачем: одна и та же проверка нужна выжимке (/squeeze) и ответу чата (/review). Чистые шаги лежат
 * в citation-check.ts, а здесь — то, что их связывает с библиотекой и моделью: текст страницы,
 * поиск похожих страниц и узкий вопрос «да или нет» с цитатой (JSON по схеме).
 *
 * Как: для каждой ссылки — вопрос модели про её страницу, при «нет» — про лучшие страницы поиска
 * по утверждению. Ход проверки уходит в `report`, итог — исправленный текст и список итогов.
 */
import type { JsonSchema } from "modelpact";

import type { BookPages } from "./book-ref.js";
import {
  applyCiteFixes,
  buildCheckPrompt,
  CHECK_SCHEMA,
  type CheckVerdict,
  type CitationCheck,
  describeCiteFix,
  findCandidatePages,
  findCiteFix,
  findCitationChecks,
  type FixedCite,
  type PageRef,
  parseCheckVerdict,
} from "./citation-check.js";
import { describeError } from "./errors.js";
import { isNote, searchKnowledge } from "./kb/search.js";
import type { KnowledgeStore } from "./kb/store.js";

/** Сколько фрагментов поиска брать для ссылки, которую страница не подтвердила. */
const CITE_SEARCH_HITS = 10;
/** Сколько разных страниц из них спросить у модели: каждая — отдельный запрос. */
const CITE_CANDIDATE_PAGES = 3;

/** Строки хода проверки: обычная и предупреждение. */
export interface CiteReport {
  readonly progress: (text: string) => void;
  readonly warn: (text: string) => void;
}

export interface CiteFixerDeps {
  readonly store: KnowledgeStore;
  /** Отдельный запрос к модели, ответ по JSON-схеме; null — модель недоступна. */
  readonly askOnce: (
    prompt: string,
    schema: JsonSchema,
  ) => Promise<string | null>;
  readonly minScore: number;
  readonly report: CiteReport;
}

/** Исправленный текст и итог каждой проверенной ссылки. */
export interface CheckedCites {
  readonly text: string;
  readonly fixed: readonly FixedCite[];
}

/** `limit` — сколько ссылок проверить, остальные остаются как есть. */
export interface FixCitationsOptions {
  readonly limit?: number;
}

export interface CiteFixer {
  /**
   * Ссылки текста сверить с библиотекой. `known` — страницы, которые модель видела (по ним
   * узнаётся книга, если имя не узнать). null — модель недоступна, текст не проверен.
   */
  readonly fixCitations: (
    text: string,
    known: readonly BookPages[],
    options?: FixCitationsOptions,
  ) => Promise<CheckedCites | null>;
}

export function makeCiteFixer(deps: CiteFixerDeps): CiteFixer {
  const { store, report } = deps;

  /** Файлы библиотеки без конспектов: по ним узнаётся книга ссылки. */
  const findLibraryPaths = (): string[] =>
    store.paths().filter((path) => !isNote(path));

  const askPagesVerdict = async (
    claim: string,
    pages: readonly PageRef[],
  ): Promise<CheckVerdict | null> => {
    const texts = pages.map((page) => ({
      ...page,
      text: store.pageText(page.path, page.page),
    }));
    const prompt = buildCheckPrompt(claim, texts);
    const answer = await deps.askOnce(prompt, CHECK_SCHEMA);
    if (answer === null) return null;
    return parseCheckVerdict(answer, texts);
  };

  const searchCandidatePages = async (
    check: CitationCheck,
  ): Promise<PageRef[]> => {
    const hits = await searchKnowledge(
      store,
      check.claim,
      CITE_SEARCH_HITS,
      deps.minScore,
    ).catch((error: unknown) => {
      report.warn(
        `    поиск по библиотеке не сработал: ${describeError(error)}`,
      );
      return [];
    });
    return findCandidatePages(hits, check, CITE_CANDIDATE_PAGES);
  };

  const fixCitations = async (
    text: string,
    known: readonly BookPages[],
    options: FixCitationsOptions = {},
  ): Promise<CheckedCites | null> => {
    const allChecks = findCitationChecks(text, findLibraryPaths(), known);
    const checks = allChecks.slice(0, options.limit ?? allChecks.length);
    const fixed: FixedCite[] = [];
    for (const check of checks) {
      report.progress(`  проверяю ссылку ${check.cite.raw}…`);
      const fix = await findCiteFix(check, {
        askVerdict: askPagesVerdict,
        searchPages: searchCandidatePages,
      });
      if (fix === null) {
        report.warn("  ! ссылки не проверены: модель недоступна");
        return null;
      }
      report.progress(`    ${describeCiteFix(check, fix)}`);
      fixed.push({ check, fix });
    }
    return { text: applyCiteFixes(text, fixed), fixed };
  };

  return { fixCitations };
}
