# modelpact-workbench

[![npm](https://img.shields.io/npm/v/modelpact-workbench)](https://www.npmjs.com/package/modelpact-workbench)
[![ci](https://github.com/AvdienkoSergey/modelpact-workbench/actions/workflows/ci.yml/badge.svg?event=pull_request)](https://github.com/AvdienkoSergey/modelpact-workbench/actions/workflows/ci.yml)
![types: TypeScript](https://img.shields.io/badge/types-TypeScript-3178c6)
![node: ≥22.13](https://img.shields.io/badge/node-%E2%89%A522.13-339933)
![OS: macOS · Linux · Windows](https://img.shields.io/badge/OS-macOS%20%C2%B7%20Linux%20%C2%B7%20Windows-555)
[![license: MIT](https://img.shields.io/badge/license-MIT-lightgrey)](LICENSE)

📖 Read in English: [README.md](README.md)

Мастерская в терминале на локальной модели [Ollama](https://ollama.com): чат, который учит
предмету, библиотека ваших книг и даташитов с поиском, конспекты, проекты, боковая панель
и проверка ответов модели. Ядро ничего не знает о предмете: электроника, химия или музыка
подключаются как объект **subject** (предмет).

Построена на [modelpact](https://github.com/AvdienkoSergey/modelpact),
[modelpact-providers](https://github.com/AvdienkoSergey/modelpact-providers),
[modelpact-tools](https://github.com/AvdienkoSergey/modelpact-tools) и
[modelpact-orchestrator](https://github.com/AvdienkoSergey/modelpact-orchestrator).

> Интерфейс, промпты и сообщения пока на русском.

## Что делает ядро

- Чат с локальной моделью: вызовы инструментов, потоковый ответ и счётчик контекста.
- База знаний: PDF и текстовые файлы → фрагменты → эмбеддинги `bge-m3` → SQLite
  (`node:sqlite`) → поиск по косинусу. Оглавления и граф знаний по книгам.
- Конспекты и проекты: `/save`, `/squeeze`, `/del`, папка проекта с шаблоном README.
- Инструмент `calculate` для любой формулы: модель не считает в уме.
- Проверка ответов: у каждого числа с единицей должен быть источник, а каждое
  равенство должно сходиться (слой 1, код); вторая
  модель ищет ошибки по смыслу (слой 2, локально или в облаке через `claude -p` или
  OpenAI-совместимый сервер).
- Боковая панель в tmux, Ghostty, WezTerm, kitty или Windows Terminal, а в остальных
  терминалах — подсказка, как открыть её вручную.
- `wb doctor`: проверяет Node, Ollama, модели и вспомогательные программы и подсказывает
  команду установки для вашей ОС.

Работает на macOS, Linux и Windows. Нужны Node.js 22.13 или новее и Ollama.

## Установка

```sh
npm install modelpact-workbench
```

## Как сделать приложение

Приложение — небольшой пакет: предмет, скрипт запуска и `bin`.

```ts
// src/subject.ts
import { defineSubject } from "modelpact-workbench";

export const chemistry = defineSubject({
  id: "chemistry",
  title: "⚗ Chemistry lab",
  persona: "You teach school chemistry. Every formula comes with units.",
  summaryFocus: "Keep the reactions and the numbers.",
  project: {
    noun: { one: "experiment", of: "experiment", many: "experiments" },
    template: "# {{name}}\n\nDate: {{date}}\n\n{{goal}}\n",
    example: "titration",
    files: "notes, measurements",
    sampleFile: "measurements.csv",
  },
  quantities: {
    units: [],
    argUnit: () => undefined,
    definitions: () => [],
    known: [],
    unsummable: [],
  },
  reviewer: {
    topic: "chemistry",
    rules: ["Flag any mixing of acids and bleach."],
  },
  tools: () => [],
});
```

```ts
// src/main.ts
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runWorkbench } from "modelpact-workbench";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");

process.exitCode = await runWorkbench({
  root, // package.json, node_modules и по умолчанию library/, journal/, projects/
  entry: resolve(root, "bin", "wb.js"), // им открываются боковая панель и окно Ghostty
  subject: async () => (await import("./subject.js")).chemistry,
  argv: process.argv.slice(2),
});
```

Предмет передаётся как функция загрузки. Настройки читаются из переменных окружения один
раз, когда загружается ядро, а `runWorkbench` выставляет их до этого. По той же причине
предмет берёт остальное ядро через подпути, например
`modelpact-workbench/tools/define.js` для `defineTool`.

Полный пример — мастерская по электронике, из которой ядро и выделено.

## Предмет

| Поле                                       | Что оно даёт ядру                                                                                                                                |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `persona`, `summaryFocus`                  | Предметная часть системного промпта и `/squeeze`.                                                                                                |
| `rules`                                    | Текст rules.md: правила модели в инструкции всегда или в ходе по словам вопроса; заменяет правила ядра с тем же именем, `/rules` показывает все. |
| `project`                                  | Как называется проект, его шаблон README и примеры файлов.                                                                                       |
| `quantities`                               | Единицы и известные числа для проверки ответа.                                                                                                   |
| `reviewer`                                 | Тема и правила для проверки второй моделью.                                                                                                      |
| `tools`                                    | Ваши инструменты (калькуляторы); ядро добавляет поиск, конспекты и файлы проекта.                                                                |
| `library`                                  | Известные книги и их роли в графе знаний.                                                                                                        |
| `diagramRules`, `reviewWords`              | Как рисовать схемы предмета; слова, по которым ответ уходит на облачную проверку.                                                                |
| `modelCheck`, `commands`, `help`, `doctor` | Эталонные задачи для `wb doctor --models` и `wb bench` (замер харнеса чата), слэш-команды, раздел `/help`, разделы `wb doctor`.                  |

## Файлы настроек

`side-panel.ts` и `quality.ts` в домашней папке типизированы пакетом:

```ts
import { defineSidePanel } from "modelpact-workbench/side-panel";
import { defineQuality } from "modelpact-workbench/quality";
```

Числа со ссылкой на книгу тоже сверяются: мало того, что число есть во фрагменте, фрагмент должен
говорить его про то же самое (номинал конденсатора со страницы о стабилизаторе — не номинал
развязывающего конденсатора). Модели `bookCheck` отвечают «да/нет» на каждое такое утверждение;
на «нет» в библиотеке ищется страница, где это сказано, и ответ исправляется по ней на месте.
Спрашивается первая модель, что ответила: по умолчанию модель чата (на `wb bench --found` она
сверила не хуже `haiku` и быстрее).
`ollama:bespoke-minicheck` спрашивается в её формате Document/Claim. Модель проверки видит и
вопрос человека: предмет утверждения часто только в нём. `wb bench --found` сравнивает другую
модель из `bookCheck` (если её нет — `haiku`) с моделью чата (один раз и трижды с голосованием) на заданиях из библиотеки:
«нет» там — страница с тем же числом про другое, которую поиск по утверждению ставит выше всех; итог — в `data/found-bench.jsonl`.

```ts
export default defineQuality({
  bookCheck: ["ollama:gemma4:12b"], // ["haiku", …] — сначала облако; [] — не сверять
});
```

Перед ответом модель чата отбирает находки поиска по библиотеке: на каждую — узкий вопрос «поможет
ли этот фрагмент ответить»: «да», «отчасти» или «нет» (CRAG). Убирается только «нет» — фрагмент о
соседнем предмете; «нет» у всех — поиск берёт следующие находки, а если и они не годятся, модель отвечает без книги
и помечает это. Цена — запрос на находку, несколько секунд к ходу; `WB_RAG_GRADE=off` выключает
отбор. `wb bench` пишет, сколько фрагментов отбор убрал и какие страницы.

Задача на расчёт проверяется и целиком. Код пересчитывает каждое равенство ответа (единицы предмета
для этого не нужны). Потом каждый слой из `quality.ts` решает задачу сам, не видя ответа: он пишет
выражения, числа считает код, и в ответе должно быть полученное значение. Первый слой с тем же
значением подтверждает ответ; два слоя, которые сошлись между собой, его опровергают, как и
единственный ответивший.

Если вопрос — расчётная задача (признак `расчётная_задача`: даны величины, нужно найти другую по
формуле), проверка строже: верны должны быть формулы, счёт и итог. Когда итог сошёлся, тот же слой
переписывает формулы ответа буквами условия, с дословными цитатами, а сравнивает их код: считает
формулу ответа и независимую при других данных — в 10 раз меньше, вдвое больше и так далее. Так
видна неверная формула, у которой число совпало случайно. Код проверяет и то, что каждый названный
в ответе результат следует из своей формулы. Приближённая формула допустима, если ответ сам назвал
её приближённой. Не удалось прочитать формулы — под ответом так и написано.

Неверное решение модель чата один раз решает заново с инструментом `calculate`, а если не
справилась, под ответ ложится решение слоёв. Сама модель чата решает как слой, только если больше
никто задачу не решил. Облачный слой получает условие (до 2000 знаков вместе с текстом вложений) и
два прошлых вопроса, без книг и без ответа; для сверки формул расчётной задачи — ещё и текст ответа
(до 6000 знаков). Строгая проверка — это один лишний запрос слою, а при ошибке в формулах ещё и
запросы следующего слоя.

Блок «Запросы» боковой панели показывает очередь запросов к моделям в моменте: какой слой спрашивает
(ответ, признаки вопроса, CRAG, сверка чисел, слои чисел, пересчёт, фоновая автопроверка, слэш-команда
вроде `/squeeze › ход 2`), какая модель (☁ — облако), ждёт она или уже пишет, сколько токенов
прочитала и написала и сколько шёл запрос; ниже — последние завершённые и итог по моделям за сессию.
«Ждёт» значит, что запрос отправлен, а модель ещё не начала писать: очередь Ollama и чтение длинного
промпта снаружи не различить. Чат пишет очередь в `data/requests.json`. Блок выключается и
настраивается в `side-panel.ts`:

```ts
export default defineSidePanel({
  requests: { count: 6 }, // сколько завершённых показать (по умолчанию 4); false — выключить
});
```

Переменные окружения (`WB_HOME`, `WB_MAIN_MODEL`, `WB_CONTEXT`, `WB_CLOUD` и другие)
перечислены в `src/config.ts`.

## Разработка

```sh
npm ci
npm run typecheck
npm run lint
npm run format:check
npm test     # node:test через tsx, против поддельной Ollama
npm run build
```

## Как помочь

Лучший подарок — приложение на другом предмете и заметка о том, чего ему не хватило в ядре.
Начните с [`CONTRIBUTING.md`](CONTRIBUTING.md).

- [`CODE_OF_CONDUCT.md`](CODE_OF_CONDUCT.md) — как мы общаемся.
- [`SECURITY.md`](SECURITY.md) — что уходит с вашего компьютера и как приватно сообщить
  об уязвимости.

## Лицензия

[MIT](LICENSE)
