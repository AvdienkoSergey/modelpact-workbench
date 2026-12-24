/**
 * Команды чата и справка: /help показывает ровно то, что работает.
 *
 * Зачем: команду легко удалить или добавить и забыть про справку; тогда человек наберёт то, чего
 * нет, или не узнает о том, что есть.
 */
import assert from "node:assert/strict";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import type { ChatContext } from "../src/commands/chat.js";

process.env.WB_HOME = await mkdtemp(join(tmpdir(), "wb-commands-"));
const { createChatCommands } = await import("../src/commands/chat.js");
const { HELP } = await import("../src/ui/help.js");

/** /quit разбирает сам цикл чата: команде нечего вернуть после выхода. */
const HANDLED_BY_CHAT_LOOP = "quit";

/** Имена команд из строк вида `/save new <имя>`; строки `wb …` — не команды чата. */
function listDocumentedCommands(): Set<string> {
  const usages = HELP.flatMap((section) => section.rows.map((r) => r.usage));
  const names = usages.flatMap(
    (usage) => /^\/([a-z-]+)/.exec(usage)?.[1] ?? [],
  );
  return new Set(names);
}

test("/help lists every chat command and nothing that does not exist", () => {
  // Команды только создаются, не выполняются: чату хватает пустых частей.
  const context = {
    screen: {},
    subjectCommands: {},
  } as unknown as ChatContext;
  const commands = Object.keys(createChatCommands(context));

  const documented = [...listDocumentedCommands()].sort();
  const existing = [...commands, HANDLED_BY_CHAT_LOOP].sort();
  assert.deepEqual(documented, existing);
});
