import tseslint from 'typescript-eslint';
import obsidianmd from "eslint-plugin-obsidianmd";
import globals from "globals";
import { globalIgnores } from "eslint/config";

export default tseslint.config(
	{
		languageOptions: {
			globals: {
				...globals.browser,
				...globals.node,
				Bun: "readonly",
			},
			parserOptions: {
				projectService: {
					allowDefaultProject: ['eslint.config.mts']
				},
				tsconfigRootDir: import.meta.dirname,
				extraFileExtensions: ['.json']
			},
		},
	},
	...obsidianmd.configs.recommended,
	{
		files: ["tests/**/*.{ts,tsx}", "scripts/**/*.ts", "version-bump.mjs"],
		languageOptions: {
			parserOptions: {
				projectService: false,
				project: "./tsconfig.tooling.json",
				tsconfigRootDir: import.meta.dirname,
			},
		},
	},
	{
		files: ["scripts/**/*.ts", "version-bump.mjs", "tests/release.test.ts"],
		rules: {
			"import/no-nodejs-modules": "off",
			"no-console": ["error", { allow: ["warn", "error", "debug", "log"] }],
		},
	},
	globalIgnores([
		"node_modules",
		"dist",
		"esbuild.config.mjs",
		"eslint.config.js",
		"versions.json",
		"main.js",
	]),
);
