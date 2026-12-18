const tseslint = require("@typescript-eslint/eslint-plugin");
const tsParser = require("@typescript-eslint/parser");

const adapterMessage = "Only an adapter talks to the platform (README, The baseline)";
const uiMessage = "UI reads data through the resolver";

module.exports = [
  {
    ignores: ["dist/**", "node_modules/**"],
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        project: ["tsconfig.json"],
        sourceType: "module",
      },
    },
    plugins: {
      "@typescript-eslint": tseslint,
    },
    rules: {
      ...tseslint.configs.recommended.rules,
      ...tseslint.configs.stylistic.rules,
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unused-vars": "error",
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "@forge/api", message: adapterMessage },
            { name: "@forge/kvs", message: adapterMessage },
          ],
        },
      ],
    },
  },
  {
    files: [
      "src/jira/client.ts",
      "src/confluence/client.ts",
      "src/store/**/*.{ts,tsx}",
      "src/index.ts",
      "src/events/**/*.{ts,tsx}",
      "src/rovo/**/*.{ts,tsx}",
      "src/writeback/**/*.{ts,tsx}",
    ],
    rules: {
      "no-restricted-imports": "off",
    },
  },
  {
    files: ["src/frontend/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [
            { name: "@forge/api", message: uiMessage },
            { name: "@forge/kvs", message: uiMessage },
            { name: "@forge/resolver", message: uiMessage },
          ],
          patterns: [{ group: ["node:*"], message: uiMessage }],
        },
      ],
    },
  },
];
