/**
 * Текст /help как данные: разделы и строки «команда — что делает».
 *
 * Зачем: выравнивание и подсветку команд делает компонент, а не пробелы в шаблонной строке.
 * Добавить команду — добавить одну строку данных.
 */
import {
  accent,
  type Block,
  type Line,
  muted,
  plain,
  strong,
  type Span,
} from "./text.js";

export interface HelpRow {
  /** Как набрать: `/save new <имя>`. Слова с `/` подсвечиваются. */
  readonly usage: string;
  /** Что делает; `\n` продолжает на следующей строке в той же колонке. */
  readonly text: string;
  /** Нужна ли, когда человек учится по курсу: остальные он увидит в /help all. */
  readonly whileStudying?: true;
}
export interface HelpSection {
  readonly title: string;
  readonly note?: string;
  readonly rows: readonly HelpRow[];
}

export const HELP: readonly HelpSection[] = [
  {
    title: "Разговор",
    rows: [
      {
        usage: "/help",
        text: "эта справка; во время курса короткая, целиком — /help all",
      },
      {
        usage: "/new",
        text: "начать разговор заново (несохранённые ходы предложит сохранить)",
        whileStudying: true,
      },
      {
        usage: "/ctx",
        text: "сколько контекста занято, что в нём и сколько ушло на облачную проверку",
        whileStudying: true,
      },
      {
        usage: "/compact",
        text: "сжать разговор в памяти модели (освобождает контекст; файл конспекта не меняется)",
      },
      {
        usage: "/think on|off|auto",
        text: "рассуждения модели: всегда / только по «Подумай» (по умолчанию) /\nauto: ещё по словам «не работает», «греется», «что выбрать»… и длинным вопросам",
      },
      {
        usage: "/diagram",
        text: "нарисовать схему к последнему ответу (то же, что «Нужна схема» в вопросе)",
      },
      {
        usage: "/diagram <номер>",
        text: "показать схему крупно; /diagram <номер> open — в браузере, /diagram list — все схемы",
      },
      {
        usage: "/rules",
        text: "правила модели: в инструкции всегда или в ходе по словам вопроса; какие сработали на последний вопрос (правка — rules.md предмета) и какие инструменты модель видела",
      },
      {
        usage: "/skill [имя]",
        text: "навыки из skills/: без имени — список, с именем — включить; /skill off <имя> — выключить",
      },
      {
        usage: "/side",
        text: "боковая панель справа (в других терминалах — wb side во втором окне)",
        whileStudying: true,
      },
      {
        usage: "/ghostty",
        text: "открыть мастерскую в новом окне Ghostty: картинки прямо в терминале и панель сама",
      },
      {
        usage: "/quit",
        text: "выход (или Ctrl+D); несохранённые ходы предложит сохранить",
        whileStudying: true,
      },
    ],
  },
  {
    title: "Проекты",
    note: "— у каждого проекта свои конспекты и свой разговор",
    rows: [
      { usage: "/project", text: "список проектов и текущий" },
      {
        usage: "/project <имя>",
        text: "перейти в проект; разговор начнётся заново",
      },
      {
        usage: "/project new <имя>",
        text: "создать проект (папка projects/<имя> с README) и перейти в него",
      },
      {
        usage: "/project off",
        text: "выйти из проекта: конспекты снова в journal/",
      },
    ],
  },
  {
    title: "Конспекты",
    note: "— полный диалог с номерами ходов; у проекта в projects/<проект>/notes/, без проекта в journal/",
    rows: [
      { usage: "/notes", text: "список конспектов" },
      {
        usage: "/save",
        text: "дописать в конспект новые ходы (в первый раз спросит, в какой)",
      },
      {
        usage: "/save new <имя>",
        text: "начать новый конспект;  /save <номер> — дописать в конспект №",
      },
      {
        usage: "/open <номер>",
        text: "открыть конспект и продолжить разговор с того места",
      },
      {
        usage: "/note",
        text: "ходы текущего конспекта: номер, дата, метка проверки ⚠ ℹ ✓",
      },
      {
        usage: "/squeeze …",
        text: "сжать в выжимку: 3-10 (ходы), 3-10 -7 (кроме 7), s1 12 (выжимку и ход), пусто — всё;\nкаждый ход модель сжимает отдельно и дописывает к прежней выжимке, не пересказывая её;\nтолько выжимки (s1 s2) — пересказ заново;\nссылки [книга, стр.] модель сверяет со страницей; не подтвердилась — ищет по всей библиотеке и ставит верную или убирает;\nпосле номеров — пожелание: /squeeze 1-6 оставь мои вопросы;\nпокажет выжимку и спросит, откатить ли: Y — всё как было, N — копия в notes/.history/ удаляется",
      },
      {
        usage: "/del <номера>",
        text: "удалить ходы: 7 (вопрос и ответ), 3-5 9, s1 (выжимку); покажет, что удалит, и спросит;\nсжатый ход вырезается из выжимки, если у него там свой раздел;\nномера остальных не сдвигаются;\nпокажет конспект без удалённого и спросит, откатить ли: Y — всё как было, N — копия в notes/.history/ удаляется",
      },
    ],
  },
  {
    title: "Библиотека и поиск",
    rows: [
      { usage: "/library", text: "что лежит в библиотеке" },
      { usage: "/index", text: "переиндексировать library/ и journal/" },
      {
        usage: "wb add <pdf> [имя]",
        text: "в оболочке: добавить книгу — копия в library/, OCR скана, индекс и оглавление",
      },
      {
        usage: "/search <запрос>",
        text: "найти в книгах и документах библиотеки без модели (в контекст не попадает)",
        whileStudying: true,
      },
      {
        usage: "/search notes <запрос>",
        text: "найти ход в конспектах любого проекта — к вопросам сами они не подкладываются",
      },
      {
        usage: "/use [номера]",
        text: "отправить найденное модели со следующим вопросом: /use 1 3 или /use (все)",
      },
      {
        usage: "/sources on|off",
        text: "подкладывать ли найденные фрагменты книг к каждому вопросу",
      },
    ],
  },
  {
    title: "Вложения",
    rows: [
      {
        usage: "/attach <путь>",
        text: "приложить файл; можно просто перетащить файл в окно терминала",
        whileStudying: true,
      },
      {
        usage: "/shot",
        text: "скриншот области экрана (macOS, Linux; на Windows — Win+Shift+S и /paste)",
        whileStudying: true,
      },
      {
        usage: "/paste",
        text: "картинка из буфера обмена (скриншот в буфер: ⌘⌃⇧4 на Mac, Win+Shift+S на Windows)",
      },
      { usage: "/drop", text: "убрать вложения, которые ещё не отправлены" },
    ],
  },
  {
    title: "Проверка",
    rows: [
      {
        usage: "/review",
        text: "проверить последний ответ: числа кодом, пересчёт калькулятором, затем моделью-проверяющим,\nв конце ссылки на книги — по страницам (до 6 ссылок, и после фоновой проверки); уже проверенный — показать вердикт, /review again — проверить заново",
      },
      {
        usage: "/review-note [N]",
        text: "проверить конспект облачной моделью (claude -p): правки ответов и выжимок сразу в файл,\nотбор — git diff / git restore -p",
      },
    ],
  },
  {
    title: "Граф знаний и план",
    rows: [
      {
        usage: "/graph",
        text: "сводка графа; /graph toc — оглавления, /graph build <тема> — сборка темы",
      },
      {
        usage: "/graph review [тема]",
        text: "проверка графа облачной моделью (claude -p); /graph render — граф.md из граф.json",
      },
      {
        usage: "/graph verify <что>",
        text: "отметить тему или понятие проверенным; /graph unverify — снять",
      },
      {
        usage: "/plan <цель>",
        text: "план уроков от простого к сложному по графу: теория → практика → лабораторная",
      },
    ],
  },
];

/** Когда идёт курс, остальные разделы почти не нужны: разговор и заметки урока сохраняются сами. */
const CHAT_WHILE_STUDYING: HelpSection = {
  title: "Чат",
  rows: HELP.flatMap(({ rows }) =>
    rows.filter(({ whileStudying }) => whileStudying === true),
  ),
};

const FOOTER = [
  "Новая строка в вопросе: Shift+Enter, Alt+Enter, Ctrl+J или \\ в конце строки.",
  "Текст из буфера вставляется одним вопросом. Backspace в начале строки возвращает к предыдущей.",
  "Ctrl+C прерывает ответ, а недописанный вопрос стирает целиком.",
];
/** Ширина колонки команд; после более длинной команды описание идёт через два пробела. */
const USAGE_COLUMN = 19;

/** `/save new <имя>` → команды подсвечены, аргументы — обычный текст. */
const highlight = (text: string): Span[] =>
  text
    .split(/((?<![\w/])\/[a-z-]+(?:\s+(?:new|notes|off))?)/)
    .filter((part) => part !== "")
    .map((part) => (part.startsWith("/") ? accent(part) : plain(part)));

/** Короткая справка на время курса: команды учёбы и немного о чате. */
export const studyHelpView = (study: readonly HelpSection[]): Block => [
  ...helpView([...study, CHAT_WHILE_STUDYING]),
  highlight("Все команды: /help all"),
];

export function helpView(sections: readonly HelpSection[] = HELP): Block {
  const lines: Line[] = [[]];
  for (const section of sections) {
    if (lines.length > 1) lines.push([]);
    lines.push([
      strong(section.title),
      ...(section.note === undefined ? [] : [plain(" "), muted(section.note)]),
    ]);
    for (const row of section.rows) {
      const [first = "", ...rest] = row.text.split("\n");
      const pad =
        row.usage.length < USAGE_COLUMN
          ? " ".repeat(USAGE_COLUMN - row.usage.length)
          : "  ";
      lines.push([
        plain("  "),
        ...highlight(row.usage),
        plain(pad),
        ...highlight(first),
      ]);
      for (const more of rest)
        lines.push([plain(" ".repeat(2 + USAGE_COLUMN)), ...highlight(more)]);
    }
  }
  lines.push([], ...FOOTER.map((text) => [muted(text)]));
  return lines;
}
