/**
 * Тесты того, что зависит от места: проверки при старте, ОС и терминал, поиск и запуск программ
 * в Windows, сообщения при старте.
 *
 * Зачем: эти пути не выполняются на Mac, где пишется wb, так что поломку в Windows или Linux
 * поймают только тесты.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { describeStartupProblems } from "../src/chat/startup.js";
import { planOpenFile } from "../src/diagrams/browser.js";
import { findLocalBrowserPaths } from "../src/diagrams/render.js";
import { findMissingModels } from "../src/ollama.js";
import { planCapture } from "../src/platform/capture.js";
import {
  parseNodeShim,
  planCommand,
  quoteForCmd,
  type CommandPlace,
} from "../src/platform/command.js";
import {
  detectOs,
  detectTerminal,
  findProgram,
} from "../src/platform/system.js";
import { blockToAnsi, type Block } from "../src/ui/index.js";

const blockText = (block: Block): string =>
  blockToAnsi({ color: false }, block);

test("detectOs and detectTerminal", () => {
  assert.equal(detectOs("darwin"), "macos");
  assert.equal(detectOs("win32"), "windows");
  assert.equal(detectOs("freebsd"), "linux");
  assert.equal(detectTerminal({ TERM_PROGRAM: "ghostty" }).kind, "ghostty");
  assert.equal(detectTerminal({ WT_SESSION: "x" }).kind, "windows-terminal");
  assert.equal(detectTerminal({ TERM_PROGRAM: "WezTerm" }).kind, "wezterm");
  assert.deepEqual(detectTerminal({ TERM_PROGRAM: "Hyper" }), {
    kind: "other",
    name: "Hyper",
  });
});

test("findProgram looks through PATH, with PATHEXT on Windows", () => {
  const files = new Set([
    "/usr/local/bin/mmdc",
    "C:\\Users\\me\\AppData\\Roaming\\npm\\mmdc.cmd",
  ]);
  const isFile = (path: string): boolean => files.has(path);
  assert.equal(
    findProgram("mmdc", "linux", { PATH: "/usr/bin:/usr/local/bin" }, isFile),
    "/usr/local/bin/mmdc",
  );
  assert.equal(
    findProgram("mmdc", "macos", { PATH: "/usr/bin" }, isFile),
    null,
  );
  const windowsEnv = {
    Path: "C:\\Windows;C:\\Users\\me\\AppData\\Roaming\\npm",
    PATHEXT: ".EXE;.CMD",
  };
  assert.equal(
    findProgram("mmdc", "windows", windowsEnv, isFile),
    "C:\\Users\\me\\AppData\\Roaming\\npm\\mmdc.cmd",
  );
});

const SHIM = `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\n"%_prog%"  "%dp0%\\node_modules\\@mermaid-js\\mermaid-cli\\src\\cli.js" %*\r\n`;

test("an npm .cmd on Windows runs its JS file with our node", () => {
  const shimPath = "C:\\npm\\mmdc.cmd";
  assert.equal(
    parseNodeShim(SHIM, shimPath),
    "C:\\npm\\node_modules\\@mermaid-js\\mermaid-cli\\src\\cli.js",
  );
  const place: CommandPlace = {
    os: "windows",
    nodePath: "C:\\node\\node.exe",
    comSpec: "cmd.exe",
    readText: () => SHIM,
  };
  const cmd = planCommand(shimPath, ["-i", "a b.mmd"], place);
  assert.deepEqual(cmd, {
    program: "C:\\node\\node.exe",
    args: [
      "C:\\npm\\node_modules\\@mermaid-js\\mermaid-cli\\src\\cli.js",
      "-i",
      "a b.mmd",
    ],
    verbatim: false,
  });
});

test("another .cmd goes through cmd.exe, quoted", () => {
  const place: CommandPlace = {
    os: "windows",
    nodePath: "node.exe",
    comSpec: "cmd.exe",
    readText: () => "@echo off\r\nfoo.exe %*",
  };
  const cmd = planCommand("C:\\tools\\x.cmd", ["a&b"], place);
  assert.equal(cmd.program, "cmd.exe");
  assert.equal(cmd.verbatim, true);
  assert.equal(
    cmd.args.at(-1),
    `"${quoteForCmd("C:\\tools\\x.cmd")} ${quoteForCmd("a&b")}"`,
  );
  assert.equal(quoteForCmd("a&b"), '^"a^&b^"');
  assert.deepEqual(
    planCommand("/usr/bin/tmux", ["-V"], { ...place, os: "linux" }),
    { program: "/usr/bin/tmux", args: ["-V"], verbatim: false },
  );
});

test("findMissingModels reports a shared name once", () => {
  const wanted = {
    main: "gemma:12b",
    embed: "bge-m3:latest",
    check: "gemma:12b",
  };
  assert.deepEqual(findMissingModels(["bge-m3"], wanted), [
    { role: "main", name: "gemma:12b" },
  ]);
});

test("start messages: Ollama is down, or a helper model is missing", () => {
  const down = describeStartupProblems({
    os: "linux",
    host: "http://127.0.0.1:11434",
    health: { kind: "down" },
    ollamaInstalled: false,
    sessionProblem: "Ollama не отвечает",
  });
  assert.match(blockText(down), /install\.sh/);
  assert.doesNotMatch(blockText(down), /Ollama не отвечает\. /);
  const lacksEmbed = describeStartupProblems({
    os: "macos",
    host: "h",
    health: { kind: "up", missing: [{ role: "embed", name: "bge-m3" }] },
    ollamaInstalled: true,
    sessionProblem: null,
  });
  assert.match(blockText(lacksEmbed), /ollama pull bge-m3/);
  assert.deepEqual(
    describeStartupProblems({
      os: "macos",
      host: "h",
      health: { kind: "up", missing: [] },
      ollamaInstalled: true,
      sessionProblem: null,
    }),
    [],
  );
});

test("planCapture: built-in tools on macOS, the first installed tool on Linux, PowerShell for the clipboard on Windows", () => {
  const none = (): boolean => false;
  assert.equal(planCapture("shot", "macos", "/tmp/a.png", none).kind, "ready");
  const grim = planCapture(
    "shot",
    "linux",
    "/tmp/a b.png",
    (name) => name === "grim" || name === "slurp",
  );
  assert.deepEqual(grim.kind === "ready" ? grim.command.args : [], [
    "-c",
    'grim -g "$(slurp)" "$1"',
    "sh",
    "/tmp/a b.png",
  ]);
  const nothing = planCapture("paste", "linux", "/tmp/a.png", none);
  assert.match(nothing.kind === "unsupported" ? nothing.hint : "", /wl-paste/);
  assert.equal(
    planCapture("shot", "windows", "C:\\a.png", none).kind,
    "unsupported",
  );
  const paste = planCapture("paste", "windows", "C:\\it's.png", none);
  assert.match(
    paste.kind === "ready" ? paste.command.args.join(" ") : "",
    /Save\('C:\\it''s\.png'/,
  );
});

test("planOpenFile: open, xdg-open, rundll32", () => {
  assert.equal(planOpenFile("macos", "/a.html").program, "open");
  assert.equal(planOpenFile("linux", "/a.html").program, "xdg-open");
  assert.deepEqual(planOpenFile("windows", "C:\\a b.html").args, [
    "url.dll,FileProtocolHandler",
    "C:\\a b.html",
  ]);
});

test("findLocalBrowserPaths on Windows uses Program Files and AppData", () => {
  const paths = findLocalBrowserPaths("windows", {
    PROGRAMFILES: "C:\\Program Files",
  });
  assert.ok(
    paths.includes(
      "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    ),
  );
});
