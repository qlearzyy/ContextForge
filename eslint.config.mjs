import { defineConfig } from "eslint/config";
import obsidian from "eslint-plugin-obsidianmd";
import tseslint from "typescript-eslint";

const standalone = ["packages/{cli,engine,mcp}/src/**/*.ts"];
const plugin = ["packages/obsidian/src/**/*.ts", "package.json", "manifest.json", "LICENSE"];

export default defineConfig(
  { files: standalone, extends: [...tseslint.configs.recommendedTypeChecked] },
  { files: plugin, extends: [...obsidian.configs.recommended] },
  {
    files: ["packages/*/src/**/*.ts"],
    languageOptions: {
      parserOptions: { project: "./tsconfig.lint.json", tsconfigRootDir: import.meta.dirname },
    },
  },
);
