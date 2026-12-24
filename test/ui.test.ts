/**
 * Тесты интерфейса: снимок чата, боковая панель и её настройки, текст и справка.
 *
 * Зачем: если сломается, панель покажет неверное состояние, или ошибка в side-panel.ts не даст
 * понятного сообщения.
 */
import { strict as assert } from "node:assert";
import { mkdtempSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  attachmentLine,
  type Line,
  blockToAnsi,
  buildSnapshot,
  type ChatFacts,
  type Columns,
  contextBar,
  contextFill,
  fit,
  helpView,
  studyHelpView,
  notesList,
  parsePanelLayout,
  parseSnapshot,
  plain,
  pressure,
  projectGoal,
  type LayoutSource,
  type FolderView,
  type Label,
  type Ordinal,
  layoutOf,
  loadPanelLayout,
  type SidePanelConfig,
  sidePanel,
  statusLine,
  strong,
  type Block,
  type Snapshot,
  width,
  wrapWords,
  s,
} from "../src/ui/index.js";
import { panelView } from "../src/side.js";

const text = (block: Block): string => blockToAnsi({ color: false }, block);
const usage = (used: number, total: number) =>
  ({ kind: "bounded", used, total }) as unknown as Parameters<
    typeof contextFill
  >[0];

const facts: ChatFacts = {
  session: { kind: "open", answering: false },
  model: "gemma",
  project: "relay",
  readme: "# relay\n\n## Цель\n\nИзучение реле\n\n## Компоненты\n",
  notes: [
    {
      path: "/p/notes/ohm.md",
      title: "Закон Ома",
      turns: 12,
      mtime: Date.parse("2026-12-06T10:00:00Z"),
    },
    {
      path: "/p/notes/tr.md",
      title: "Очень длинное название конспекта про транзисторы",
      turns: 3,
      mtime: Date.parse("2026-12-05T10:00:00Z"),
    },
  ],
  linkedNote: "/p/notes/ohm.md",
  unsaved: 2,
  skills: [
    {
      name: "конспекты",
      description:
        "как вести, сохранять и сжимать мои конспекты (выжимки ходов)",
    },
    { name: "esp32", description: "пины и питание ESP32" },
  ],
  activeSkills: new Set(["конспекты"]),
  usage: usage(8000, 32000),
  attachments: 1,
  autoSearch: true,
  think: "off",
};

test("snapshot: the current notes are a number in the list, the folder comes from the project", () => {
  const snap = buildSnapshot(facts, 42);
  assert.deepEqual(snap.notes.current, {
    kind: "listed",
    ordinal: 1,
    unsaved: 2,
  });
  assert.deepEqual(snap.project, {
    kind: "chosen",
    slug: "relay",
    name: "relay",
    goal: "Изучение реле",
  });
  const elsewhere = buildSnapshot(
    { ...facts, linkedNote: "/other/new.md" },
    42,
  );
  assert.deepEqual(elsewhere.notes.current, {
    kind: "unlisted",
    title: "new",
    unsaved: 2,
  });
  assert.deepEqual(
    buildSnapshot({ ...facts, session: { kind: "closed" } }, 42).session,
    { kind: "closed" },
  );
});

test("snapshot: to JSON and back with no loss", () => {
  const snap = buildSnapshot(facts, 42);
  const back = parseSnapshot(JSON.parse(JSON.stringify(snap)));
  assert.ok(back.ok);
  assert.deepEqual(back.value, snap);
});

/* eslint-disable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access --
   the test breaks a parsed snapshot on purpose, so it reaches into JSON with no type to follow. */
test("snapshot: the parser rejects impossible states and says where the error is", () => {
  const json = JSON.parse(JSON.stringify(buildSnapshot(facts, 42))) as Record<
    string,
    any
  >;
  const broken = (patch: (j: Record<string, any>) => void): string => {
    const copy = structuredClone(json);
    patch(copy);
    const result = parseSnapshot(copy);
    assert.ok(!result.ok, "должен быть отвергнут");
    return result.error;
  };
  assert.match(
    broken((j) => (j.notes.current.ordinal = 3)),
    /notes: current.ordinal 3 больше числа конспектов \(2\)/,
  );
  assert.match(
    broken((j) => (j.notes.items[1].turns = -1)),
    /notes\.items\[1\]\.turns: ожидалось целое ≥ 0/,
  );
  assert.match(
    broken((j) => (j.context.total = 0)),
    /context\.total: ожидалось целое > 0/,
  );
  assert.match(
    broken((j) => (j.session = { kind: "busy" })),
    /session\.kind/,
  );
  assert.match(
    broken((j) => (j.version = 1)),
    /version/,
  );
  assert.match(
    broken((j) => (j.model = "  ")),
    /model: пустая строка/,
  );
});
/* eslint-enable @typescript-eslint/no-explicit-any, @typescript-eslint/no-unsafe-member-access */

test("types: a chat that is closed and answering cannot be written", () => {
  // @ts-expect-error — у закрытой сессии нет answering
  const impossible: Snapshot["session"] = { kind: "closed", answering: true };
  assert.ok(impossible);
});

test("context: unbounded is not lost, the limits are in one place", () => {
  assert.equal(
    contextFill({ kind: "unbounded", used: 5000 } as never).kind,
    "unbounded",
  );
  assert.match(
    text([
      contextBar(
        contextFill({ kind: "unbounded", used: 5000 } as never),
        12 as Columns,
      ),
    ]),
    /5\.0k · без предела/,
  );
  assert.equal(pressure(contextFill(usage(8000, 32000))), "roomy");
  assert.equal(pressure(contextFill(usage(25000, 32000))), "tight");
  assert.equal(pressure(contextFill(usage(30000, 32000))), "critical");
  assert.match(
    text(
      statusLine(buildSnapshot({ ...facts, usage: usage(30000, 32000) }, 42)),
    ),
    /контекст почти закончился/,
  );
  // total = 0 не превращается в деление на ноль.
  assert.equal(contextFill(usage(10, 0)).kind, "unbounded");
});

test("text: escape codes and line breaks do not get into a span, the width is true", () => {
  const span = s("plain", "a\x1b[31mb\nc");
  assert.equal(span.text, "ab c");
  const line = [strong("Закон"), plain(" Ома и транзисторы")];
  assert.equal(width(line), 23);
  const cut = fit(line, 10 as Columns);
  assert.equal(width(cut), 10);
  assert.equal(cut[0]!.tone, "strong");
});

test("panel: everything is in place and not wider than the column", () => {
  const view = panelView(
    { kind: "ok", snapshot: buildSnapshot(facts, 42) },
    () => true,
  );
  const block = sidePanel(view, 30 as Columns, {
    source: { kind: "default" },
    folders: [],
    title: "⚡ Мастерская",
  });
  const out = text(block);
  for (const part of [
    "⚡ Мастерская",
    "relay",
    "Изучение реле",
    "Закон Ома",
    "+2",
    "конспекты",
    "8.0k/32.0k",
    "свободно 75%",
    "вложений: 1",
    "ждёт вопроса",
    "(2) projects/relay",
    "МОДЕЛЬ",
    "gemma",
    "как вести, сохранять",
  ])
    assert.ok(out.includes(part), part);
  for (const gone of ["ЕЩЁ", "автопоиск"]) assert.ok(!out.includes(gone), gone);
  for (const line of sidePanel(view, 24 as Columns))
    assert.ok(width(line) <= 24, JSON.stringify(line));
});

test("panel: closed, gone, no file, broken file", () => {
  const snap = buildSnapshot(facts, 42);
  assert.match(
    text(
      sidePanel(
        panelView({
          kind: "ok",
          snapshot: { ...snap, session: { kind: "closed" } },
        }),
        30 as Columns,
      ),
    ),
    /wb закрыт/,
  );
  assert.match(
    text(
      sidePanel(
        panelView({ kind: "ok", snapshot: snap }, () => false),
        30 as Columns,
      ),
    ),
    /пропал без \/quit/,
  );
  assert.match(
    text(sidePanel(panelView({ kind: "missing" }), 30 as Columns)),
    /не запускался/,
  );
  assert.match(
    text(
      sidePanel(
        panelView({ kind: "broken", reason: "version: ожидалось 2" }),
        40 as Columns,
      ),
    ),
    /version: ожидалось 2/,
  );
});

test("/notes: the current one is marked, an empty list is a separate case", () => {
  const out = text(notesList(buildSnapshot(facts, 42), () => "вчера"));
  assert.match(out, /1\. Закон Ома · ходов: 12 · изменён вчера ● текущий/);
  assert.match(
    text(
      notesList(
        buildSnapshot({ ...facts, notes: [], linkedNote: null }, 42),
        () => "",
      ),
    ),
    /конспектов нет/,
  );
});

test("project goal from README", () => {
  assert.equal(
    projectGoal("# relay\n\n## Цель\n\nИзучение реле\n\n## Компоненты\n"),
    "Изучение реле",
  );
  assert.equal(
    projectGoal("# x\n\n## Цель\n\n_(опишите, что должен делать прототип)_\n"),
    null,
  );
  assert.equal(projectGoal("# x\n"), null);
});

test("/help: the command column is aligned, commands are highlighted", () => {
  const block = helpView();
  const out = text(block);
  assert.match(out, /^ {2}\/notes {13}список конспектов$/m);
  assert.match(
    out,
    /^ {21}покажет выжимку и спросит, откатить ли: Y — всё как было, N — копия в notes\/\.history\/ удаляется$/m,
  );
  const save = block.find((l) => l.some((sp) => sp.text === "/save new"));
  assert.ok(
    save?.some((sp) => sp.tone === "accent" && sp.text === "/save"),
    "вторая команда в описании тоже подсвечена",
  );
});

test("/help during a course: the study commands, a little of the chat and the way to the rest", () => {
  const course = { title: "Курс", rows: [{ usage: "/lesson", text: "урок" }] };
  const out = text(studyHelpView([course]));
  assert.match(out, /Курс\n {2}\/lesson[\s\S]*Чат\n[\s\S]*\/quit/);
  assert.match(out, /\/help all/);
  assert.doesNotMatch(out, /\/squeeze|\/graph/);
});

test("attachment: the caption is built from facts", () => {
  const text = (line: Line): string => line.map((span) => span.text).join("");
  assert.equal(
    text(
      attachmentLine({
        kind: "image",
        path: "/tmp/схема.png",
        base64: "",
        bytes: 2048,
      }),
    ),
    "  + 🖼  схема.png (2 КБ)",
  );
  assert.equal(
    text(
      attachmentLine({
        kind: "text",
        path: "/tmp/a.pdf",
        text: "",
        origin: { kind: "file", totalChars: 10, isCut: false },
      }),
    ),
    "  + 📄 a.pdf (10 символов)",
  );
  assert.match(
    text(
      attachmentLine({
        kind: "text",
        path: "/tmp/a.pdf",
        text: "",
        origin: { kind: "file", totalChars: 10, isCut: true },
      }),
    ),
    /обрезан/,
  );
  assert.equal(
    text(
      attachmentLine({
        kind: "text",
        path: "ds.pdf, с. 3",
        text: "",
        origin: { kind: "hit", n: 2 },
      }),
    ),
    "  + 📚 [2] ds.pdf, с. 3",
  );
});

test("wrapWords: by words, a long word is cut, extra lines become «…»", () => {
  assert.deepEqual(
    wrapWords("как вести и сжимать конспекты", 12 as Columns, 3 as Ordinal),
    ["как вести и", "сжимать", "конспекты"],
  );
  assert.deepEqual(
    wrapWords("раз два три четыре", 8 as Columns, 1 as Ordinal),
    ["раз два…"],
  );
  assert.deepEqual(wrapWords("сверхдлинноеслово", 6 as Columns, 5 as Ordinal), [
    "сверхд",
    "линное",
    "слово",
  ]);
});

const layout = (json: unknown) => parsePanelLayout(json);
/** Настройки так, как их экспортирует side-panel.ts: те же типы, что видит редактор. */
const fileSource = (config: SidePanelConfig): LayoutSource => {
  const parsed = parsePanelLayout(config);
  assert.ok(parsed.ok, parsed.ok ? "" : parsed.error);
  return { kind: "file", layout: parsed.value };
};
const problem = (json: unknown): string => {
  const result = layout(json);
  assert.ok(!result.ok, "должен быть отвергнут");
  return result.error;
};

test("side-panel.ts: true, false and an object; defaults are filled in", () => {
  const result = layout({
    title: "Лаба",
    width: 40,
    context: false,
    notes: { count: 3 },
    skills: true,
    folders: [
      { path: "/library", count: 5, name: "Библиотека" },
      { path: "projects/relay/" },
    ],
  });
  assert.ok(result.ok);
  const l = result.value;
  assert.equal(l.title, "Лаба");
  assert.equal(l.width, 40);
  assert.deepEqual(l.context, { kind: "hidden" });
  assert.deepEqual(l.notes, { kind: "shown", count: 3 });
  assert.deepEqual(l.skills, { kind: "shown", descriptions: true });
  assert.deepEqual(l.project, { kind: "shown", goal: true });
  assert.deepEqual(l.folders, [
    { path: "library", count: 5, name: "Библиотека" },
    { path: "projects/relay", count: 5, name: "projects/relay" },
  ]);
  const empty = layout({});
  assert.ok(empty.ok);
  assert.deepEqual(empty.value, layoutOf({ kind: "default" }));
});

test("side-panel.ts: errors say where and what is allowed", () => {
  assert.match(
    problem({ contxt: true }),
    /^лишнее поле "contxt"; можно: title, width, project, note, notes, skills, context, model, requests, folders, order, status$/,
  );
  assert.match(
    problem({ order: ["skils"] }),
    /^order\[0\]: неизвестный блок "skils"; есть: project, note, notes, skills, context, model, requests, folders или путь папки/,
  );
  assert.match(
    problem({ order: ["model", "notes", "model"] }),
    /^order: "model" указано дважды$/,
  );
  assert.match(
    problem({ order: ["/books"] }),
    /^order: папки "\/books" нет в folders$/,
  );
  assert.match(problem({ order: [3] }), /^order\[0\]: ожидалось имя блока/);
  assert.match(
    problem({ notes: { limit: 3 } }),
    /^notes: лишнее поле "limit"; можно: count$/,
  );
  assert.match(
    problem({ notes: { count: 0 } }),
    /^notes\.count: ожидался номер ≥ 1, а не 0$/,
  );
  assert.match(
    problem({ notes: "да" }),
    /^notes: ожидалось true, false или объект с настройками, а не "да"$/,
  );
  assert.match(
    problem({ context: { on: true } }),
    /^context: ожидалось true\/false/,
  );
  assert.match(
    problem({ width: 5 }),
    /^width: ширина от 20 до 80 колонок, а не 5$/,
  );
  assert.match(problem({ title: " " }), /^title: пустая строка$/);
  assert.match(
    problem({ folders: [{ path: "../secrets" }] }),
    /^folders\[0\]\.path: путь "\.\.\/secrets" выходит за пределы мастерской$/,
  );
  assert.match(
    problem({ folders: [{ path: "library", cnt: 3 }] }),
    /^folders\[0\]: лишнее поле "cnt"; можно: path, count, name$/,
  );
  assert.match(
    problem({ folders: [{ count: 3 }] }),
    /^folders\[0\]\.path: ожидался путь строкой/,
  );
  assert.match(
    problem({ folders: [{ path: "/library" }, { path: "library/" }] }),
    /^folders: папка "library" указана дважды$/,
  );
});

test("panel: blocks turn off, folders are drawn after them; broken settings are shown", () => {
  const view = panelView(
    { kind: "ok", snapshot: buildSnapshot(facts, 42) },
    () => true,
  );
  const source = fileSource({
    title: "Лаба",
    project: false,
    notes: false,
    context: false,
    status: false,
    skills: { descriptions: false },
    folders: [{ path: "library", count: 2, name: "Книги" }, { path: "nope" }],
  });
  assert.equal(source.kind, "file");
  const entry = (name: string, isDir = false) => ({
    name: name as Label,
    isDir,
  });
  const folders: FolderView[] = [
    {
      folder: layoutOf(source).folders[0]!,
      listing: {
        kind: "listed",
        entries: [
          entry("datasheets", true),
          entry("Борисов, «Юный радиолюбитель» (1985)"),
          entry("errata.md"),
        ],
      },
    },
    { folder: layoutOf(source).folders[1]!, listing: { kind: "missing" } },
  ];
  const out = text(sidePanel(view, 34 as Columns, { source, folders }));
  assert.match(out, /^Лаба$/m);
  for (const gone of [
    "ПРОЕКТ",
    "КОНСПЕКТЫ",
    "КОНТЕКСТ",
    "как вести",
    "ждёт вопроса",
    "errata.md",
  ])
    assert.ok(!out.includes(gone), gone);
  for (const part of [
    "КОНСПЕКТ",
    "НАВЫКИ",
    "МОДЕЛЬ",
    "Книги (3)",
    "· datasheets/",
    "· Борисов, «Юный",
    "… ещё 1",
    "нет папки nope/",
  ])
    assert.ok(out.includes(part), part);
  assert.ok(out.indexOf("МОДЕЛЬ") < out.indexOf("Книги"));

  const broken: LayoutSource = {
    kind: "broken",
    reason: "notes.count: ожидался номер ≥ 1, а не 0",
  };
  const shown = text(
    sidePanel(view, 34 as Columns, { source: broken, folders: [] }),
  );
  assert.match(shown, /side-panel\.ts не разобрать/);
  assert.match(shown, /ПРОЕКТ/);
});

test("side-panel.ts: order — named items on top, the rest after them, folders can go between blocks", () => {
  const names = (json: unknown): string[] => {
    const result = layout(json);
    assert.ok(result.ok, result.ok ? "" : result.error);
    return result.value.order.map((slot) =>
      slot.kind === "block" ? slot.block : `/${slot.folder.path}`,
    );
  };
  const folders = [
    { path: "library" },
    { path: "projects" },
    { path: "journal" },
  ];
  assert.deepEqual(names({}), [
    "project",
    "note",
    "notes",
    "skills",
    "context",
    "model",
    "requests",
    "/library",
  ]);
  assert.deepEqual(
    names({ folders, order: ["model", "/projects", "skills"] }),
    [
      "model",
      "/projects",
      "skills",
      "project",
      "note",
      "notes",
      "context",
      "requests",
      "/library",
      "/journal",
    ],
  );
  assert.deepEqual(
    names({ folders, order: ["folders", "/journal", "project"] }),
    [
      "/library",
      "/projects",
      "/journal",
      "project",
      "note",
      "notes",
      "skills",
      "context",
      "model",
      "requests",
    ],
  );
});

test("panel: blocks and folders are drawn in the order from order", () => {
  const view = panelView(
    { kind: "ok", snapshot: buildSnapshot(facts, 42) },
    () => true,
  );
  const source = fileSource({
    folders: [{ path: "library", name: "Книги" }],
    order: ["model", "/library", "project"],
  });
  assert.equal(source.kind, "file");
  const out = text(sidePanel(view, 34 as Columns, { source, folders: [] }));
  const at = (part: string): number => out.indexOf(part);
  assert.ok(
    at("МОДЕЛЬ") < at("Книги") &&
      at("Книги") < at("ПРОЕКТ") &&
      at("ПРОЕКТ") < at("КОНСПЕКТ\n"),
    out,
  );
  assert.ok(at("ждёт вопроса") > at("МОДЕЛЬ"));
});

test("side-panel.ts: the file loads, an edit shows at once, errors come with a reason", async () => {
  const dir = mkdtempSync(join(tmpdir(), "wb-panel-"));
  const file = join(dir, "side-panel.ts");
  assert.deepEqual(await loadPanelLayout(file), { kind: "default" });

  writeFileSync(
    file,
    "const config: { width: number } = { width: 40 };\nexport default config;\n",
  );
  const first = await loadPanelLayout(file);
  assert.equal(first.kind === "file" && first.layout.width, 40);

  writeFileSync(file, "export default { width: 50 };\n");
  utimesSync(file, new Date(), new Date(Date.now() + 5000));
  const second = await loadPanelLayout(file);
  assert.equal(second.kind === "file" && second.layout.width, 50);

  const broken = async (source: string): Promise<string> => {
    writeFileSync(file, source);
    utimesSync(file, new Date(), new Date(Date.now() + Math.random() * 1e6));
    const loaded = await loadPanelLayout(file);
    assert.equal(loaded.kind, "broken");
    return loaded.reason;
  };
  assert.match(
    await broken("export default { notes: { count: 0 } };\n"),
    /^notes\.count: ожидался номер ≥ 1, а не 0$/,
  );
  assert.match(
    await broken("export const width = 40;\n"),
    /нет export default/,
  );
  assert.match(await broken("export default { width: ;\n"), /^не загрузить:/);
});

test("plural picks the Russian word form by the number", async () => {
  const { plural } = await import("../src/ui/index.js");
  const forms = ["ход", "хода", "ходов"] as const;
  assert.deepEqual(
    [0, 1, 2, 5, 11, 12, 21, 22, 25, 111].map((n) => plural(n, forms)),
    [
      "0 ходов",
      "1 ход",
      "2 хода",
      "5 ходов",
      "11 ходов",
      "12 ходов",
      "21 ход",
      "22 хода",
      "25 ходов",
      "111 ходов",
    ],
  );
});

test("the project shows the name from its README heading, the folder stays the slug", () => {
  const snap = buildSnapshot(
    {
      ...facts,
      project: "servoprivod",
      readme: "# сервопривод\n\n## Цель\n\nЧетыре сервы\n",
    },
    42,
  );
  assert.deepEqual(snap.project, {
    kind: "chosen",
    slug: "servoprivod",
    name: "сервопривод",
    goal: "Четыре сервы",
  });
});

test("a typo gets a command suggestion; a calculator result line skips the circuit drawing", async () => {
  const { guessCommand, resultLine } = await import("../src/chat/hints.js");
  const names = ["project", "notes", "note", "open", "save", "search"];
  assert.equal(guessCommand("proj", names), "project");
  assert.equal(guessCommand("serch", names), "search");
  assert.equal(guessCommand("no", names), null); // note и notes — неоднозначно
  assert.equal(guessCommand("xyz", names), null);
  assert.equal(
    resultLine(
      "Vin ── R1 ──┬── Vout\n            R2\n            ┴ GND\nVout = Vin·R2/(R1+R2) = 3.11 V",
    ),
    "Vout = Vin·R2/(R1+R2) = 3.11 V",
  );
  assert.equal(resultLine("R = 150 Ω\nP = 0.06 Вт"), "R = 150 Ω");
});

test("Y/N questions: only an explicit yes is yes; Enter and the end of input are no", async () => {
  const { isYesAnswer } = await import("../src/chat/screen.js");
  for (const yes of ["y", "Y", "yes", "д", "Да", " y "])
    assert.equal(isYesAnswer(yes), true, yes);
  for (const no of ["", "n", "N", "нет", "/notes", "yep"])
    assert.equal(isYesAnswer(no), false, no);
  assert.equal(isYesAnswer(null), false);
});
