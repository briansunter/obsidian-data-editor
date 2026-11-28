# Obsidian Data Editor

Edit JSON and YAML files inside Obsidian with a visual tree editor.

The plugin registers a custom file view for `.json`, `.yaml`, and `.yml` files. Documents are parsed into a collapsible tree where you can browse nested data, edit scalar values inline, add or remove keys and items, search by key/value/path, and copy paths. A CodeMirror-backed source mode and a side-by-side split mode are always available, so unusual constructs are never trapped behind the GUI.

Requires Obsidian 1.1.0 or newer. Saves use Obsidian's atomic file-processing API to detect concurrent edits from other panes or tools.

YAML files keep their comments, anchors, aliases, tags, and multi-document structure across edits whenever the operation supports preservation. Schema validation can be enabled per file glob from the settings tab; schemas are loaded from inside the vault. No network requests are made.

![A YAML reading list in split mode, with a book title selected in the tree and its source visible alongside it](docs/screenshots/tree-source-split.png)

## Features

### Tree mode
- Collapsible tree of nested objects, arrays, mappings, and sequences
- Inline edit for scalar values (string, number, boolean, null) with type-aware inputs; editing a `null` cell auto-detects the typed value's type
- Inline rename of object keys
- Add property / add item (insert-before / insert-after exist at the adapter level but are not yet exposed in the UI)
- Delete, duplicate, move up/down within a parent
- Type conversion (string ↔ number ↔ boolean ↔ null ↔ object ↔ array) with a confirm prompt for lossy YAML changes
- Use the arrow keys to browse, expand, and collapse rows. **Home** and **End** jump to the first and last visible rows. Large trees also have **Previous rows** and **Next rows** controls.
- Select a row to show its editing actions. Select its type to convert the value.
- Search keys, values, and paths. **Enter** and **Shift+Enter** move between matches, and **Escape** clears the search.
- Copy node path as JSON Pointer
- Undo / redo across tree edits
- Empty-document landing card with one-click "Object / Array / String / Number / true / false / null" root creation

### YAML
- Comments, anchors, aliases, and tags shown as metadata badges on each row
- Operations preserve comments and anchors when the underlying yaml AST supports it; potentially-lossy edits prompt for confirmation (toggleable in settings)
- Multi-document files exposed as switchable document tabs; all documents are saved together so unedited documents are never dropped
- YAML constructs that cannot be represented unambiguously by string/index tree paths (for example non-string keys, special collection tags, precision-unsafe numbers, or duplicate anchors) remain available unchanged in source mode

### Source / split mode
- CodeMirror 6 source editor with JSON / YAML syntax highlighting, bracket matching, fold gutters, and line numbers
- Split mode shows the tree and source side by side, or stacks them when the Obsidian pane is narrow

### Validation
- JSON Schema validation via AJV (draft-07 by default)
- Schemas mapped to file globs in the settings tab (`pattern => path/to/schema.json`); patterns use `*` (any chars except `/`) and `**` (any chars)
- Diagnostics surface inline on the affected row, in a diagnostics panel below the tree, and in the status bar
- Vault-local only — no schemas are fetched over the network

### File handling
- Auto-save with configurable debounce (default 500 ms)
- Manual `Save now` from the toolbar
- Saving is blocked (both manual and auto) while the document has parse errors; override with the "Allow saving invalid source" advanced setting

## Settings

The settings tab exposes general (default mode, expansion depth, auto-save), JSON (indentation, sort keys on save, trailing newline), YAML (show anchors / aliases, confirm lossy operations), schema validation (enable, mapping table), and advanced (large-file threshold, allow saving invalid source) sections.

## Development

```bash
bun install
bun run dev         # watch build (writes main.js to repo root)
bun run build       # source type-check + production bundle
bun run typecheck:tooling  # strict type-check for tests and Bun scripts
bun run lint
bun test            # Bun unit and component tests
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
