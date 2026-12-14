/**
 * Тесты открытия боковой панели в каждом терминале, `--home` и переезда в Ghostty.
 *
 * Зачем: неверный аргумент здесь ничего не откроет или откроет панель с данными чужой мастерской, и
 * видно это только в терминале, который мы руками не проверяем.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import { splitHomeOption } from "../src/home-option.js";
import {
  buildGhosttyWindowScript,
  detectGhosttyInstall,
  planGhosttyLaunch,
  shouldSuggestGhostty,
} from "../src/platform/ghostty.js";
import {
  buildGhosttySplitScript,
  chooseSplitMethod,
  describeManualSplit,
  opensByItself,
  planSplit,
  type PanelLaunch,
  type SplitPlace,
} from "../src/platform/split.js";
import { detectTerminal } from "../src/platform/system.js";

const place = (
  env: NodeJS.ProcessEnv,
  os: SplitPlace["os"] = "macos",
  insideTmux = false,
): SplitPlace => ({
  os,
  terminal: detectTerminal(env),
  insideTmux,
  weztermPane: env.WEZTERM_PANE ?? null,
});

const launch: PanelLaunch = {
  nodePath: "/opt/node/bin/node",
  wbScript: "/lab/bin/wb.js",
  root: "/lab",
  home: null,
  envPath: "/usr/bin",
  width: 34,
  columns: 170,
};

test("chooseSplitMethod: tmux first, Ghostty only on macOS, the rest by hand", () => {
  assert.equal(
    chooseSplitMethod(place({ TERM_PROGRAM: "ghostty" }, "macos", true)).kind,
    "tmux",
  );
  assert.equal(
    chooseSplitMethod(place({ TERM_PROGRAM: "ghostty" })).kind,
    "ghostty-applescript",
  );
  assert.equal(
    chooseSplitMethod(place({ TERM_PROGRAM: "ghostty" }, "linux")).kind,
    "manual",
  );
  assert.equal(
    chooseSplitMethod(place({ WT_SESSION: "1" }, "windows")).kind,
    "windows-terminal",
  );
  assert.deepEqual(
    chooseSplitMethod(place({ TERM_PROGRAM: "WezTerm", WEZTERM_PANE: "3" })),
    { kind: "wezterm", pane: "3" },
  );
  const apple = chooseSplitMethod(place({ TERM_PROGRAM: "Apple_Terminal" }));
  assert.equal(opensByItself(apple), false);
  assert.equal(planSplit(apple, launch).length, 0);
  assert.match(
    apple.kind === "manual" ? describeManualSplit(apple) : "",
    /wb side/,
  );
});

test("tmux: a split on the right, the focus stays, our node runs wb side", () => {
  const [split] = planSplit({ kind: "tmux" }, launch);
  assert.deepEqual(split, {
    program: "tmux",
    args: [
      "split-window",
      "-h",
      "-d",
      "-l",
      "34",
      "-c",
      "/lab",
      "/opt/node/bin/node",
      "/lab/bin/wb.js",
      "side",
    ],
    verbatim: false,
  });
});

test("Windows Terminal: a share of the width, then the focus back to the chat", () => {
  const commands = planSplit(
    { kind: "windows-terminal" },
    { ...launch, home: "D:\\lab-data" },
  );
  assert.deepEqual(commands[0]!.args, [
    "-w",
    "0",
    "split-pane",
    "-V",
    "-s",
    "0.20",
    "-d",
    "/lab",
    "/opt/node/bin/node",
    "/lab/bin/wb.js",
    "side",
    "--home",
    "D:\\lab-data",
  ]);
  assert.deepEqual(commands[1]!.args, ["-w", "0", "move-focus", "left"]);
});

test("WezTerm: split the chat's pane and activate it again", () => {
  const commands = planSplit({ kind: "wezterm", pane: "7" }, launch);
  assert.equal(commands.length, 2);
  assert.ok(commands[0]!.args.includes("--pane-id"));
  assert.deepEqual(commands[1]!.args, [
    "cli",
    "activate-pane",
    "--pane-id",
    "7",
  ]);
});

test("the Ghostty script quotes paths and passes --home", () => {
  const script = buildGhosttySplitScript({
    ...launch,
    nodePath: "/Users/me/My Node/node",
    home: "/data/it's",
  });
  assert.match(
    script,
    /set command of cfg to "'\/Users\/me\/My Node\/node' '\/lab\/bin\/wb.js' 'side' '--home' '\/data\/it'\\\\''s'"/,
  );
  assert.match(script, /PATH=\/Users\/me\/My Node:\/usr\/bin/);
});

test("splitHomeOption takes --home out of the arguments", () => {
  assert.deepEqual(splitHomeOption(["side", "--home", "/x"]), {
    home: "/x",
    rest: ["side"],
  });
  assert.deepEqual(splitHomeOption(["--home=/y", "doctor"]), {
    home: "/y",
    rest: ["doctor"],
  });
  assert.deepEqual(splitHomeOption(["ask", "привет"]), {
    home: null,
    rest: ["ask", "привет"],
  });
});

test("detectGhosttyInstall: the app on macOS, the program on Linux, none on Windows", () => {
  const search = {
    env: { PATH: "/usr/bin:/opt/ghostty/bin" },
    homeDir: "/Users/me",
    isFolder: (p: string) => p === "/Users/me/Applications/Ghostty.app",
    isFile: (p: string) => p === "/opt/ghostty/bin/ghostty",
  };
  assert.deepEqual(detectGhosttyInstall({ ...search, os: "macos" }), {
    kind: "app",
    path: "/Users/me/Applications/Ghostty.app",
  });
  assert.deepEqual(detectGhosttyInstall({ ...search, os: "linux" }), {
    kind: "program",
    path: "/opt/ghostty/bin/ghostty",
  });
  assert.deepEqual(detectGhosttyInstall({ ...search, os: "windows" }), {
    kind: "absent",
  });
});

test("Ghostty is offered only outside it and outside tmux", () => {
  const app = { kind: "app", path: "/Applications/Ghostty.app" } as const;
  assert.equal(
    shouldSuggestGhostty(
      detectTerminal({ TERM_PROGRAM: "Apple_Terminal" }),
      false,
      app,
    ),
    true,
  );
  assert.equal(
    shouldSuggestGhostty(
      detectTerminal({ TERM_PROGRAM: "ghostty" }),
      false,
      app,
    ),
    false,
  );
  assert.equal(
    shouldSuggestGhostty(
      detectTerminal({ TERM_PROGRAM: "Apple_Terminal" }),
      true,
      app,
    ),
    false,
  );
  assert.equal(
    shouldSuggestGhostty(detectTerminal({}), false, { kind: "absent" }),
    false,
  );
});

test("planGhosttyLaunch: a new window by AppleScript or ghostty -e", () => {
  const chat = {
    nodePath: "/opt/node/bin/node",
    wbScript: "/lab/bin/wb.js",
    root: "/lab",
    home: null,
    envPath: "/usr/bin",
  };
  assert.match(
    buildGhosttyWindowScript(chat),
    /new window with configuration cfg/,
  );
  assert.deepEqual(
    planGhosttyLaunch({ kind: "program", path: "/usr/bin/ghostty" }, chat),
    {
      program: "/usr/bin/ghostty",
      args: [
        "--working-directory=/lab",
        "-e",
        "/opt/node/bin/node",
        "/lab/bin/wb.js",
      ],
      verbatim: false,
    },
  );
  assert.equal(planGhosttyLaunch({ kind: "absent" }, chat), null);
});
