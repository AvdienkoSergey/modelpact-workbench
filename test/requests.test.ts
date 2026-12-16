/**
 * Очередь запросов к моделям: учёт, метки слоёв, обёртка fetch для Ollama, файл для панели и
 * блок «Запросы» в боковой панели.
 */
import { strict as assert } from "node:assert";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import {
  currentLayer,
  RequestLedger,
  trackOllama,
  withDefaultLayer,
  withLayer,
} from "../src/requests.js";
import {
  type Block,
  blockToAnsi,
  buildQueue,
  buildSnapshot,
  type ChatFacts,
  type Columns,
  parsePanelLayout,
  parseQueue,
  readQueue,
  sidePanel,
  width,
  writeQueue,
} from "../src/ui/index.js";
import { panelView, parsePanelMark } from "../src/side.js";

const text = (block: Block): string => blockToAnsi({ color: false }, block);

/** Часы, которые двигает тест. */
function fakeClock(start = 1_000_000): {
  now: () => number;
  at: (ms: number) => void;
} {
  let current = start;
  return { now: () => current, at: (ms) => void (current = ms) };
}

test("layers: a label reaches the code inside, nested labels join, the default label only fills a gap", async () => {
  assert.equal(currentLayer(), "служебный");
  await withLayer("/squeeze", async () => {
    await Promise.resolve();
    assert.equal(currentLayer(), "/squeeze");
    await withLayer("ход 3", async () => {
      await Promise.resolve();
      assert.equal(currentLayer(), "/squeeze › ход 3");
    });
    withDefaultLayer("ответ", () => assert.equal(currentLayer(), "/squeeze"));
  });
  withDefaultLayer("ответ", () => assert.equal(currentLayer(), "ответ"));
});

test("ledger: waiting → writing → done; totals add up per model; the newest finished is first", () => {
  const clock = fakeClock();
  const ledger = new RequestLedger(clock.now);
  let changes = 0;
  ledger.onChange(() => {
    changes += 1;
  });
  const answer = withLayer("ответ", () =>
    ledger.begin({ model: "gemma4:12b", place: "local" }),
  );
  const grade = ledger.begin({
    model: "gemma4:12b",
    place: "local",
    layer: "CRAG",
  });
  assert.deepEqual(
    ledger.active().map((r) => [r.layer, r.state.kind]),
    [
      ["ответ", "waiting"],
      ["CRAG", "waiting"],
    ],
  );
  clock.at(1_002_000);
  answer.progress(5);
  assert.deepEqual(ledger.active()[0]!.state, {
    kind: "writing",
    firstAt: 1_002_000,
  });
  assert.equal(ledger.active()[0]!.wrote, 5);
  grade.finish({ read: 1800, wrote: 40 });
  clock.at(1_014_000);
  answer.finish({ read: 2100, wrote: 312 });
  assert.equal(ledger.active().length, 0);
  assert.deepEqual(
    ledger.finished().map((r) => r.layer),
    ["ответ", "CRAG"],
  );
  assert.deepEqual(ledger.totals(), [
    {
      model: "gemma4:12b",
      place: "local",
      requests: 2,
      read: 3900,
      wrote: 352,
      costUsd: 0,
    },
  ]);
  assert.ok(changes >= 5);
});

test("ledger: a cloud call adds what claude reports, and a failure keeps its reason", () => {
  const ledger = new RequestLedger(fakeClock().now);
  const cloud = ledger.begin({
    model: "haiku",
    place: "cloud",
    layer: "фон: автопроверка",
  });
  cloud.add({ read: 4000, wrote: 150, costUsd: 0.004 });
  cloud.add({ read: 200, wrote: 30, costUsd: 0.001 });
  cloud.finish();
  const failed = ledger.begin({ model: "sonnet", place: "cloud" });
  failed.fail("бюджет исчерпан");
  const [last, first] = ledger.finished();
  assert.equal(last!.state.kind, "failed");
  assert.deepEqual([first!.read, first!.wrote], [4200, 180]);
  assert.ok(Math.abs(first!.costUsd - 0.005) < 1e-9);
});

/** Поток Ollama: куски ответа и последняя строка со счётчиками. */
function ollamaStream(lines: readonly object[]): Response {
  const body = lines.map((line) => `${JSON.stringify(line)}\n`).join("");
  return new Response(body, { status: 200 });
}

const settle = (): Promise<void> => new Promise((done) => setTimeout(done, 10));

test("trackOllama: model from the request, counters from the last line, the answer is passed on untouched", async () => {
  const ledger = new RequestLedger();
  const base: typeof fetch = async () =>
    ollamaStream([
      { message: { content: "Ре" }, done: false },
      { message: { content: "ле" }, done: false },
      { done: true, prompt_eval_count: 1234, eval_count: 56 },
    ]);
  const tracked = trackOllama(base, ledger);
  const response = await withLayer("CRAG", () =>
    tracked("http://ollama/api/chat", {
      method: "POST",
      body: JSON.stringify({ model: "gemma4:12b", messages: [] }),
    }),
  );
  const own = await response.text();
  assert.match(own, /"Ре"/);
  await settle();
  const [done] = ledger.finished();
  assert.equal(done!.layer, "CRAG");
  assert.equal(done!.model, "gemma4:12b");
  assert.equal(done!.state.kind, "done");
  assert.deepEqual([done!.read, done!.wrote], [1234, 56]);
});

test("trackOllama: embeddings are not counted; an error line and a refused request are failures", async () => {
  const ledger = new RequestLedger();
  const replies: Response[] = [
    new Response("{}", { status: 200 }),
    ollamaStream([{ error: "model not found" }]),
    new Response("nope", { status: 500 }),
  ];
  const tracked = trackOllama(async () => replies.shift()!, ledger);
  await tracked("http://ollama/api/embed", { method: "POST", body: "{}" });
  await (
    await tracked("http://ollama/api/chat", { method: "POST", body: "{}" })
  ).text();
  await tracked("http://ollama/api/generate", { method: "POST", body: "{}" });
  await settle();
  assert.deepEqual(
    ledger.finished().map((r) => r.state.kind),
    ["failed", "failed"],
  );
});

test("trackOllama: a stream cut by Ctrl+C is aborted, not done", async () => {
  const ledger = new RequestLedger();
  const stop = new AbortController();
  const base: typeof fetch = async (_input, init) => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(
          new TextEncoder().encode('{"message":{"content":"a"}}\n'),
        );
        init?.signal?.addEventListener("abort", () =>
          controller.error(new Error("aborted")),
        );
      },
    });
    return new Response(stream, { status: 200 });
  };
  const tracked = trackOllama(base, ledger);
  const response = await tracked("http://ollama/api/chat", {
    method: "POST",
    body: "{}",
    signal: stop.signal,
  });
  await settle();
  assert.equal(ledger.active()[0]!.state.kind, "writing");
  stop.abort();
  await response.text().catch(() => undefined);
  await settle();
  assert.equal(ledger.finished()[0]!.state.kind, "aborted");
});

test("queue file: to JSON and back with no loss; a broken file says why", async () => {
  const ledger = new RequestLedger(fakeClock().now);
  ledger.begin({ model: "gemma4:12b", place: "local", layer: "ответ" });
  const done = ledger.begin({
    model: "haiku",
    place: "cloud",
    layer: "слои чисел",
  });
  done.add({ read: 10, wrote: 2, costUsd: 0.01 });
  done.finish();
  const queue = buildQueue(ledger, 42, 2_000_000);
  const back = parseQueue(JSON.parse(JSON.stringify(queue)));
  assert.ok(back.ok, back.ok ? "" : back.error);
  assert.deepEqual(back.value, queue);
  const dir = mkdtempSync(join(tmpdir(), "wb-queue-"));
  const file = join(dir, "requests.json");
  await writeQueue(queue, file);
  const read = readQueue(file);
  assert.equal(read.kind, "ok");
  assert.equal(readQueue(join(dir, "none.json")).kind, "missing");
  const bad = parseQueue({
    ...queue,
    active: [{ ...queue.active[0], state: { kind: "lost" } }],
  });
  assert.ok(!bad.ok);
  assert.match(bad.error, /active\[0\]\.state\.kind/);
});

const facts: ChatFacts = {
  session: { kind: "open", answering: true },
  model: "gemma4:12b",
  project: null,
  readme: "",
  notes: [],
  linkedNote: null,
  unsaved: 0,
  skills: [],
  activeSkills: new Set(),
  usage: { kind: "unknown" } as never,
  attachments: 0,
  autoSearch: true,
  think: "off",
};

function panelQueue(): ReturnType<typeof buildQueue> {
  const clock = fakeClock(1_000_000);
  const ledger = new RequestLedger(clock.now);
  const answer = ledger.begin({
    model: "gemma4:12b",
    place: "local",
    layer: "ответ",
  });
  ledger.begin({ model: "gemma4:12b", place: "local", layer: "CRAG" });
  clock.at(1_002_000);
  answer.progress(40);
  const cloud = ledger.begin({
    model: "haiku",
    place: "cloud",
    layer: "фон: автопроверка",
  });
  cloud.add({ read: 4200, wrote: 180, costUsd: 0.012 });
  clock.at(1_008_000);
  cloud.finish();
  const cut = ledger.begin({
    model: "gemma4:12b",
    place: "local",
    layer: "/squeeze › ход 2",
  });
  cut.abort();
  return buildQueue(ledger, 42, 1_008_000);
}

test("panel: the requests block shows what runs, what finished and the session totals, no wider than the column", () => {
  const view = panelView(
    { kind: "ok", snapshot: buildSnapshot(facts, 42) },
    () => true,
  );
  const queue = { kind: "ok", queue: panelQueue() } as const;
  const block = sidePanel(view, 30 as Columns, {
    source: { kind: "default" },
    folders: [],
    queue,
    now: 1_014_000,
  });
  const out = text(block);
  for (const part of [
    "ЗАПРОСЫ (2)",
    "● ответ",
    "14с",
    "пишет 40",
    "◌ CRAG",
    "ждёт",
    "✓ фон: автопроверка",
    "☁ haiku · 4.2k→180 · $0.01",
    "✗ /squeeze › ход 2",
    "отменён",
    "за сессию:",
  ])
    assert.ok(out.includes(part), `${part}\n${out}`);
  for (const line of block) assert.ok(width(line) <= 30, JSON.stringify(line));
});

test("panel: requests of another or a closed chat are not shown as running; the block turns off in side-panel.ts", () => {
  const queue = { kind: "ok", queue: panelQueue() } as const;
  const other = panelView(
    { kind: "ok", snapshot: buildSnapshot(facts, 7) },
    () => true,
  );
  assert.match(
    text(
      sidePanel(other, 30 as Columns, {
        source: { kind: "default" },
        folders: [],
        queue,
      }),
    ),
    /ЗАПРОСЫ\n {2}пока не было/,
  );
  const gone = panelView(
    { kind: "ok", snapshot: buildSnapshot(facts, 42) },
    () => false,
  );
  const shown = text(
    sidePanel(gone, 30 as Columns, {
      source: { kind: "default" },
      folders: [],
      queue,
    }),
  );
  assert.ok(!shown.includes("◌ CRAG"));
  assert.ok(shown.includes("✓ фон: автопроверка"));
  const off = parsePanelLayout({ requests: false });
  assert.ok(off.ok);
  const live = panelView(
    { kind: "ok", snapshot: buildSnapshot(facts, 42) },
    () => true,
  );
  assert.ok(
    !text(
      sidePanel(live, 30 as Columns, {
        source: { kind: "file", layout: off.value },
        folders: [],
        queue,
      }),
    ).includes("ЗАПРОСЫ"),
  );
  const two = parsePanelLayout({ requests: { count: 1 } });
  assert.ok(two.ok);
  const few = text(
    sidePanel(live, 30 as Columns, {
      source: { kind: "file", layout: two.value },
      folders: [],
      queue,
    }),
  );
  assert.ok(few.includes("/squeeze"));
  assert.ok(!few.includes("фон: автопроверка"));
  assert.ok(!parsePanelLayout({ requests: { cout: 1 } }).ok);
});

test("panel: what does not fit the window is named, not cut silently; skill descriptions go first", () => {
  const withSkills: ChatFacts = {
    ...facts,
    skills: [
      {
        name: "конспекты",
        description: "как вести, сохранять и сжимать мои конспекты",
      },
      {
        name: "esp32",
        description: "пины и питание ESP32 и всё про них подробно",
      },
    ],
  };
  const live = panelView(
    { kind: "ok", snapshot: buildSnapshot(withSkills, 42) },
    () => true,
  );
  const queue = { kind: "ok", queue: panelQueue() } as const;
  const setup = {
    source: { kind: "default" },
    folders: [],
    queue,
    now: 1_014_000,
  } as const;
  const full = sidePanel(live, 30 as Columns, setup);
  assert.ok(text(full).includes("как вести"));
  const terse = sidePanel(live, 30 as Columns, {
    ...setup,
    rows: full.length - 3,
  });
  assert.ok(terse.length <= full.length - 3);
  assert.ok(!text(terse).includes("как вести"));
  assert.ok(text(terse).includes("ЗАПРОСЫ"));
  const tight = sidePanel(live, 30 as Columns, { ...setup, rows: 24 });
  assert.ok(tight.length <= 24, String(tight.length));
  assert.match(text(tight), /↓ не влезло: .*ЗАПРОСЫ/);
});

test("side.pid: the panel's process and version; a mark without a version is from an older wb", () => {
  assert.deepEqual(parsePanelMark("123\n1.24.1\n"), {
    pid: 123,
    version: "1.24.1",
  });
  assert.deepEqual(parsePanelMark("123"), { pid: 123, version: null });
  assert.equal(parsePanelMark(""), null);
});
