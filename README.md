# Data Editor

Open a JSON or YAML file as an editable tree. Expand a long list, find a value by path, or switch to **Split** to see how a tree edit changes the source. YAML comments and anchors are preserved for supported edits.

https://github.com/user-attachments/assets/ca6f671f-1703-4d2f-84b9-4cec60cafef0

![A coffee recipe in split view, with its editable YAML tree and source side by side](./docs/screenshots/tree-source-split.png)

## Try it

1. Open a `.json`, `.yaml`, or `.yml` file in your vault.
2. Expand an object or array and select a row. Double-click a scalar value or press **Enter** to edit it. Press **F2** to rename a key.
3. Select **Split** to compare the tree and source. **Save now** writes the document immediately. Auto-save is enabled by default.

Files and optional validation schemas stay in your vault. The plugin works offline.

## Install

Requires Obsidian 1.1.0 or later.

Open **Settings → Community plugins → Browse**, search for **Data Editor**, then choose **Install** and **Enable**. [View the directory listing](https://community.obsidian.md/plugins/data-editor).

For a manual installation:

1. Download `main.js`, `manifest.json`, and `styles.css` from the [latest release](https://github.com/briansunter/obsidian-data-editor/releases/latest).
2. Place all three files in `.obsidian/plugins/data-editor/` inside your vault.
3. Reload Obsidian, open **Settings → Community plugins**, and enable **Data Editor**.

## Local schema validation

The optional schema validator interprets the JSON schemas you configure in your vault. Files and validation results stay local.

## Features

### Tree mode
- Collapsible tree of nested objects, arrays, mappings, and sequences
- Inline edit for scalar values (string, number, boolean, null) with type-aware inputs; editing a `null` cell auto-detects the typed value's type
- Inline rename of object keys
- Add property / add item (insert-before / insert-after exist at the adapter level but are not yet exposed in the UI)
- Delete, duplicate, move up/down within a parent
- Convert between strings, numbers, booleans, null, objects, and arrays. Before a conversion discards data, review the path and the current and new values. Collections show an item or property count. **Cancel** leaves the source and undo history unchanged. YAML confirmation follows your settings.
- Use the arrow keys to browse, expand, and collapse rows. **Home** and **End** jump to the first and last visible rows. Large trees also have **Previous rows** and **Next rows** controls.
- Select a row to show its editing actions. Select its type to convert the value. Adding a child selects the new row. Renaming a key keeps the branch expanded.
- **Enter** edits a scalar or toggles a branch. **F2** renames a key. **Escape** cancels an inline edit. For multiline values, press **Ctrl+Enter** or **Cmd+Enter** to commit.
- Search keys, values, and paths. **Enter** and **Shift+Enter** move between matches, and **Escape** clears the search.
- The path above the tree follows the selection or search result. Select a parent in the path to jump back to it, or select **Copy path** to copy a JSON Pointer such as `/settings/items/0`. If the clipboard is unavailable, the path appears in a text field for manual copying.
- Undo / redo across tree edits
- Empty-document landing card with one-click "Object / Array / String / Number / true / false / null" root creation

### YAML
- Comments, anchors, aliases, and tags shown as metadata badges on each row
- Operations preserve comments and anchors when the underlying yaml AST supports it; potentially-lossy edits prompt for confirmation (toggleable in settings)
- Multi-document files exposed as switchable document tabs; all documents are saved together so unedited documents are never dropped
- YAML constructs that cannot be represented unambiguously by string/index tree paths (for example non-string keys, special collection tags, precision-unsafe numbers, or duplicate anchors) remain available unchanged in source mode
- Files whose aliases expand to more than 100 references open in source mode with a warning. That limit guards against alias-expansion attacks. Source edits save normally.

### Source / split mode
- CodeMirror 6 source editor with JSON / YAML syntax highlighting, bracket matching, fold gutters, and line numbers
- Split mode shows the tree and source side by side, or stacks them when the Obsidian pane is narrow
- Source mode skips tree rendering and tree search while you type. Returning to **Tree** or **Split** restores the selected path if it still exists.

### Validation
- JSON Schema validation using the local Draft 7 interpreter
- Schemas mapped to file globs in the settings tab (`pattern => path/to/schema.json`); patterns use `*` (any chars except `/`) and `**` (any chars)
- Diagnostics surface inline on the affected row, in a diagnostics panel below the tree, and in the status bar
- Vault-local only — no schemas are fetched over the network

### File handling
- Auto-save with configurable debounce (default 500 ms)
- Manual `Save now` from the toolbar
- Saving is blocked (both manual and auto) while the document has parse errors; override with the "Allow saving invalid source" advanced setting
- If another app or sync changes the open file, a Data Editor pane with no unsaved edits reloads the new contents. A pane with unsaved edits keeps them, reports the conflict, and never overwrites the other change.
- JSON tree edits change only the edited text. Key order (including integer-like keys such as `"10"`), number literals such as `9007199254740993` or `1e400`, string escapes, and the formatting of everything else stay as written. **Format** reformats the whole file. Files with duplicate keys open in source mode.

![A search for temperature highlights the matching property in the recipe tree](./docs/screenshots/tree-search.png)

## Settings

The settings tab exposes general (default mode, expansion depth, auto-save), JSON (indentation, sort keys on save, trailing newline), YAML (show anchors / aliases, confirm lossy operations), schema validation (enable, mapping table), and advanced (large-file threshold, allow saving invalid source) sections.

## Development

```bash
bun install
bun run dev         # watch build (writes main.js to repo root)
bun run build       # source type-check + production bundle
bun run typecheck:tooling  # strict type-check for tests and Bun scripts
bun run lint
bun run test        # Bun unit and component tests
bun run test:coverage  # Bun test suite with coverage
bun run smoke       # adapter contract smoke tests
bun run validate:release  # validate release metadata and a built main.js
bun run check       # run the full local CI gate
```

The repo uses [Bun](https://bun.com) for installs, scripts, unit tests, coverage, and the smoke harness. `bun install` resolves the CodeMirror peer-range conflict via the `overrides` block in `package.json`; if you have to fall back to npm, use `npm install --legacy-peer-deps`.

To iterate against a real vault, point the plugin at it once and then run the watch script:

```bash
echo "/path/to/vault/.obsidian/plugins/data-editor" > .dev-vault
bun run dev:vault   # rebuilds on .ts changes and syncs main.js / manifest.json / styles.css
```

`.dev-vault` is gitignored. The vault path can also be supplied via `OBSIDIAN_VAULT_PLUGIN_DIR=...` or as the first CLI arg. After a sync, reload the plugin in Obsidian (Settings → Community plugins → toggle Data Editor off / on, or press `Cmd+R` if Hot Reload is installed).

## License

0BSD

Third-party license texts are included in the [bundled dependency notices](./THIRD-PARTY-NOTICES.txt).

Portions derived from the Obsidian plugin template are copyright (C) 2020–2025 by Dynalist Inc. and distributed under the same 0BSD license.
