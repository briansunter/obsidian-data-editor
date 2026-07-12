# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project

Obsidian community plugin (`id: data-editor`) that registers a custom `FileView` for `.json`, `.yaml`, and `.yml` files and renders a React-based tree/source editor inside it. Plugin lifecycle lives in `src/main.ts`; everything else hangs off the view.

## Commands

```bash
bun install                        # install (or: npm install --legacy-peer-deps — Obsidian's CodeMirror peer ranges conflict; package.json overrides resolve it)
bun run dev                        # esbuild watch → writes main.js to repo root
bun run typecheck                  # strict source type check
bun run typecheck:tooling          # strict type check for tests and Bun scripts
bun run build                      # source type check + production esbuild bundle
bun run lint                       # eslint . using eslint-plugin-obsidianmd
bun test                           # Bun unit and component test suite
bun run test:coverage              # Bun test suite with coverage
bun run smoke                      # adapter contract smoke tests
bun run validate:release           # validate release metadata and a built main.js
bun run check                      # full local CI gate
bun run dev:vault                  # watch + sync main.js / manifest.json / styles.css into a real Obsidian vault
```

`bun run dev:vault` resolves the destination plugin folder from (in order): first CLI arg → `OBSIDIAN_VAULT_PLUGIN_DIR` env var → first line of `.dev-vault` (gitignored). After a sync, reload the plugin in Obsidian (toggle off/on under Community plugins, or `Cmd+R` with Hot Reload installed).

## Build & bundling notes

- Bundler: esbuild (`esbuild.config.mjs`), `format: cjs`, `target: es2018`, single-file output to `main.js` at the repo root (this is the file Obsidian loads).
- The CodeMirror packages (`@codemirror/*`, `@lezer/*`), `obsidian`, and `electron` are marked `external` — they are provided by the Obsidian runtime. Do not import them from anywhere that would tree-shake their imports away or rebundle them.
- TypeScript is in strict mode with `noUncheckedIndexedAccess: true` — array/object indexing returns `T | undefined`. `bun run build` runs `tsc -noEmit` first; type errors fail the build even though esbuild itself doesn't type-check.
- React JSX uses the new transform (`jsx: react-jsx`); no need to import React just for JSX.

## Architecture

Three layers, with a strict dependency direction (`view` → `app` → `components`/`adapters` → `model`):

### 1. Obsidian shell (`src/main.ts`, `src/view/`)

- `DataEditorPlugin` (main.ts) registers the view, registers the three file extensions to it, and adds the settings tab. Keep this file minimal.
- `DataEditorView` (`view/DataEditorView.tsx`) extends `FileView`. On `onLoadFile` it reads the file, mounts a React 19 `createRoot`, and passes `onSave` / `loadVaultFile` callbacks back into the React app. Always unmount the root in `onUnloadFile` to avoid leaks across file switches.
- `viewTypes.ts` exports `VIEW_TYPE_DATA_EDITOR` and `detectFormat(extension)`.

### 2. React app (`src/app/`, `src/components/`)

- `DataEditorApp.tsx` is the single state owner — it holds source text, parsed document, expanded/selected ids, undo/redo stacks, search state, schema validator, etc. **All edits flow through one `dispatch(operation)` function** that calls the active adapter's `applyOperation`, then re-serializes and updates `source`.
- `useAutoSave` debounces saves; saves are blocked when the source has parse errors unless `allowSavingInvalidSource` is on.
- Components (`Toolbar`, `TreePane`, `TreeRow`, `ScalarEditor`, `CodeMirrorSource`, `DiagnosticsPanel`, `EmptyDocumentPlaceholder`) are presentational — they receive callbacks from `DataEditorApp` and never call adapters directly.
- `CodeMirrorSource` uses CodeMirror 6 with `@codemirror/lang-json` / `@codemirror/lang-yaml`. The CM packages are externalized in the bundle (provided by Obsidian).

### 3. Format-agnostic model + per-format adapters (`src/model/`, `src/adapters/`)

This is the core abstraction — understand it before changing edit behavior.

- `DataDocumentAdapter` (`adapters/DataDocumentAdapter.ts`) is the interface every format implements: `parse(source) → ParseResult`, `selectDocument(doc, index)`, `serialize(doc, opts)`, `buildTree(doc, expanded) → TreeNode[]`, `getValue(doc, path)`, `applyOperation(doc, op) → OperationResult`. The React layer talks only to this interface — `pickAdapter(format)` in `DataEditorApp` selects between `jsonAdapter` and `yamlAdapter`.
- `model/path.ts` defines `DataPath` (a list of `key | index | document` segments) plus canonical-id, JSON-pointer, and dot-path encodings. **`pathToCanonicalId` URL-encodes keys** so a literal key `"a/k:b"` cannot collide with the nested path `a → b` — preserve this when adding new segment types.
- `model/operations.ts` defines the closed set of `DataOperation` variants (`set-value`, `rename-key`, `insert-child`, `delete-node`, `duplicate-node`, `move-node`, `convert-node`). Both adapters must handle every variant.
- `model/tree.ts` flattens a value into the `TreeNode[]` rendered by `TreePane`. Adapters may add `metadata` (anchor/alias/tag/comment badges) per row.
- `model/diagnostics.ts` is the shared shape returned from parse errors and from schema validation.

### Adapter specifics

- **`jsonAdapter`** treats the parsed document as plain JS values (`structuredClone` for immutable updates). Serialization honors `jsonIndent`, `jsonTrailingNewline`, and `jsonSortKeysOnFormat`.
- **`yamlAdapter`** uses the `yaml` package's `Document` AST and mutates a **clone of the active AST document** to preserve comments, anchors, aliases, tags, and multi-document layout. `ParsedDocument.raw` carries the `YamlState` (documents array + active index + version). Multi-doc files are exposed through `documentCount` / `activeDocumentIndex` and the Adapter's `selectDocument(doc, i)` interface.
- **Adapter Operations are immutable at the boundary**: `applyOperation` must leave its input `ParsedDocument` unchanged and return a candidate Document. Lossy YAML Operations return `lossiness: { level, reason }`; `DataEditorApp` shows a `window.confirm` and discards the candidate if rejected.
- **Source-only YAML is an intentional capability boundary**: when valid YAML cannot be represented unambiguously by `DataPath`, `ParsedDocument.treeSupported` is false, the original stream is byte-preserved, and the UI keeps source mode available instead of approximating semantics.

### Schema validation (`src/schema/`)

- `parseSchemaMappings(raw)` reads the textarea setting (one `pattern => path/to/schema.json` per line, `#` comments).
- `glob.ts#globToRegex` implements just `*` (no slashes) and `**` (any chars). No other glob features.
- `compileSchema` / `validateAgainstSchema` use AJV draft-07 + `ajv-formats`. Schemas are loaded via the `loadVaultFile` callback passed from the view — never via `fetch`. The plugin must remain offline-only.

## Conventions

- Use **Bun** for scripts where possible. The Obsidian runtime itself is a browser/Electron environment — `src/` code must stay browser-compatible (no `node:*` imports). Build/dev scripts (`scripts/`, `esbuild.config.mjs`) may use Node/Bun APIs.
- `manifest.json` `id` is `data-editor` and **must not change** (Obsidian treats it as stable API). Bump `version` here and in `versions.json` (mapping plugin version → minimum app version) for releases; tags must match `version` exactly with no leading `v`, and the release must attach `main.js`, `manifest.json`, and `styles.css` as individual assets.
- Styling: use Obsidian CSS variables in `styles.css` rather than hard-coded colors so themes work.
- All cleanup must go through `this.register*` helpers on the plugin so unload is leak-free.
- `isDesktopOnly: false` — don't introduce desktop-only APIs without flipping this.

## Testing

Tests use Bun's test runner. Run `bun test` for unit/component coverage, `bun run smoke` for adapter contract smoke checks, or `bun run check` for the complete build, source/tooling typechecks, release validation, lint, tests, and smoke gate.

## Agent skills

### Issue tracker

Issues are tracked locally as markdown files under `.scratch/<feature>/` in this repo. See `docs/agents/issue-tracker.md`.

### Triage labels

Canonical default vocabulary (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

Single-context repo — one `CONTEXT.md` + `docs/adr/` at the repo root (lazily created by `/grill-with-docs`). See `docs/agents/domain.md`.
