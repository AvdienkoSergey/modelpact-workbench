import js from "@eslint/js";
import { defineConfig } from "eslint/config";
import tseslint from "typescript-eslint";
import prettier from "eslint-config-prettier";

export default defineConfig(
  { ignores: ["dist/**"] },
  {
    files: ["**/*.ts", "**/*.js"],
    extends: [
      js.configs.recommended,
      tseslint.configs.strictTypeChecked,
      tseslint.configs.stylisticTypeChecked,
      // Last, so it switches off every rule Prettier already decides.
      prettier,
    ],
    languageOptions: {
      parserOptions: {
        // The config files sit outside tsconfig's `include`; without this the
        // type-aware parser refuses to read them at all.
        projectService: { allowDefaultProject: ["*.config.js", "*.config.ts"] },
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // `el.onx = (e) => console.log(e)` is the shape the DOM asks for.
      "@typescript-eslint/no-confusing-void-expression": [
        "error",
        { ignoreArrowShorthand: true },
      ],
      // A number in a template literal is safe; the rule is for objects that
      // become "[object Object]".
      "@typescript-eslint/restrict-template-expressions": [
        "error",
        { allowNumber: true },
      ],
      "@typescript-eslint/no-unnecessary-condition": [
        "error",
        { allowConstantLoopConditions: true },
      ],
      // tsconfig has `noUncheckedIndexedAccess`, so every `xs[i]` is
      // `T | undefined`. In an index loop or a table lookup that cannot miss,
      // `!` says so in one character; a guard there would be a branch no input
      // reaches.
      "@typescript-eslint/no-non-null-assertion": "off",
      // Spreading a string splits it into code points, not UTF-16 units — that
      // is the point wherever terminal width is counted.
      "@typescript-eslint/no-misused-spread": [
        "error",
        { allow: [{ from: "lib", name: "string" }] },
      ],
      // `() => {}` is the no-op: a default logger, a `.catch` that means "ignore".
      "@typescript-eslint/no-empty-function": [
        "error",
        { allow: ["arrowFunctions"] },
      ],
      // A terminal app strips ANSI escapes, and those start with a control
      // character by definition.
      "no-control-regex": "off",
      // `node:test` collects the promise `test()` and `describe()` return
      // itself; awaiting one at the top of a file is not how it is used.
      "@typescript-eslint/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            {
              from: "package",
              package: "node:test",
              name: ["test", "it", "describe", "suite"],
            },
          ],
        },
      ],
    },
  },
  {
    // A fake stands in for an async dependency, so it keeps the async
    // signature with nothing to await.
    files: ["test/**/*.ts"],
    rules: { "@typescript-eslint/require-await": "off" },
  },
  {
    // Config files are outside tsconfig's `include`, so tsc never types them
    // and the type-aware rules have nothing to read.
    files: ["**/*.config.{js,ts}"],
    extends: [tseslint.configs.disableTypeChecked],
  },
);
