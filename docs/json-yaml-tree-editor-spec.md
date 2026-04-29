# JSON and YAML tree editor specification

Status: Draft implementation spec  
Target repository: [Data Editor](https://github.com/briansunter/obsidian-data-editor)  
Reference repository: [CSV Sheet Editor](https://github.com/briansunter/obsidian-csv-editor)  
Last reviewed: 2026-04-28

## 1. Summary

Build an Obsidian community plugin that opens `.json`, `.yaml`, and `.yml` files in a rich visual tree editor. The editor should make structured data files practical to browse and edit without leaving Obsidian, while preserving safe text-file behavior: local-only operation, predictable saves, explicit validation, keyboard accessibility, and a reliable source fallback.

The reference CSV editor already demonstrates the preferred architectural shape for this plugin:

- Register a custom `FileView` for file extensions.
- Mount a React application inside the view.
- Keep `main.ts` focused on lifecycle, view registration, extension registration, settings loading, and settings tab registration.
- Use Obsidian CSS variables for all visual styling.
- Persist settings through `loadData()` and `saveData()`.
- Debounce auto-save and expose a manual save action.

This plugin should evolve that pattern from a flat spreadsheet model into a nested tree model for JSON and YAML.

## 2. Goals

1. Open JSON and YAML files in a dedicated rich tree editor.
2. Display nested objects, arrays, YAML mappings, YAML sequences, scalar values, comments, anchors, aliases, and multi-document YAML in a collapsible tree.
3. Let users edit structured data through GUI controls instead of raw text whenever possible.
4. Support collapse/expand, search, keyboard navigation, copy/paste, add/delete/duplicate/move operations, and path copy.
5. Validate JSON/YAML syntax and show precise diagnostics.
6. Optionally validate against JSON Schema when configured.
7. Preserve data safely and avoid lossy YAML rewrites where possible.
8. Keep all default operation local/offline. Network schema fetching must be opt-in.
9. Build in small modules rather than adding a large `main.ts`.
10. Keep the plugin mobile-compatible unless a future feature requires desktop-only APIs.

## 3. Non-goals for the first release

- Full JSONPath query language editing.
- Arbitrary remote schema discovery or automatic schema downloads by default.
- A general-purpose code editor replacement for Obsidian's native editor.
- Binary, compressed, or encrypted structured-data formats.
- Streaming edits of files too large to fit in memory.
- Full YAML custom tag semantic editing. Unknown tags should be displayed and preserved, but not deeply interpreted in v1.
- A form generator that turns every schema into a bespoke form. Schema help should improve editing, not replace the tree.

## 4. Research notes from existing editors

The spec borrows proven patterns from existing tools, but avoids embedding a heavy full editor unless that becomes necessary.

### JSON Editor Online and `jsoneditor`

`jsoneditor` and the newer `svelte-jsoneditor` support multiple modes such as tree/text/code/preview, tree editing, search, context menus, cut/copy/paste, duplicate, transform, sort, expand/collapse, undo/redo, and schema validation. Those are strong signals that users expect tree and source modes, context actions, path-based navigation, and validation in the same tool.

Design implication: v1 should include Tree and Source modes, a clear toolbar, context menu actions, undo/redo, expand/collapse controls, and validation status.

Sources:

- [jsoneditor GitHub](https://github.com/josdejong/jsoneditor)
- [svelte-jsoneditor GitHub](https://github.com/josdejong/svelte-jsoneditor)

### VS Code JSON editing

VS Code's JSON support emphasizes schema-aware validation, completions, hover descriptions, formatting, folding, and breadcrumbs/outline-style navigation. Users who manage JSON config files are likely to expect schema validation and discoverable allowed properties.

Design implication: JSON Schema should be a first-class optional validation layer. The tree editor should show schema-derived descriptions, required/missing properties, enum choices, defaults, and type mismatch errors.

Source:

- [VS Code JSON documentation](https://code.visualstudio.com/docs/languages/json)

### YAML editor extensions and language servers

YAML tooling commonly provides validation, completion, hover information, formatting, document symbols/outline, folding, custom tags, anchors, and schema mappings. YAML's data model also includes features that JSON does not have, so a JSON-only object model is not enough.

Design implication: YAML parsing must use an AST/document library that can preserve comments, anchors, aliases, tags, and multiple documents. The UI must surface these features instead of silently discarding them.

Sources:

- [Red Hat YAML extension for VS Code](https://marketplace.visualstudio.com/items?itemName=redhat.vscode-yaml)
- [monaco-yaml](https://github.com/remcohaszing/monaco-yaml)
- [`yaml` package documentation](https://eemeli.org/yaml/)

### Obsidian plugin integration

The CSV reference shows the intended Obsidian integration: `registerView`, `registerExtensions`, `FileView`, `vault.read`, and `vault.modify`. The JSON/YAML plugin should follow the same pattern.

Source:

- [Obsidian plugin documentation](https://docs.obsidian.md/Plugins/Getting+started/Build+a+plugin)

## 5. Product shape

### Plugin identity

Recommended release metadata:

- Plugin id: `data-editor`
- Plugin name: `Data Editor`
- Package name: `obsidian-data-editor`
- Description: `Edit JSON and YAML files in a visual tree editor.`
- Extensions: `.json`, `.yaml`, `.yml`
- Desktop only: `false`

The plugin id must be stable after release. If this repo has already been released with another id, do not change it without an explicit migration decision.

### Primary user workflows

1. User opens a `.json` file in Obsidian.
2. Obsidian displays a tree editor instead of plain markdown/source view.
3. User expands nested objects and arrays.
4. User edits a scalar value inline.
5. The editor validates the document.
6. The file auto-saves after the configured delay or saves when the user selects **Save**.
7. User can switch to Source mode if the tree cannot represent a structure or if direct text editing is preferred.

Second common workflow:

1. User opens a `.yaml` file with comments and anchors.
2. The editor displays each YAML document in tabs or a document switcher.
3. Comments appear as muted annotation rows or in the inspector.
4. Anchors and aliases are shown as small labels next to affected nodes.
5. User edits ordinary mappings, sequences, and scalar values in the tree.
6. The editor preserves comments, anchors, tags, and multi-document separators on save whenever the changed operation supports preservation.

Third common workflow:

1. User searches for `apiKey`, `.database.host`, or `localhost`.
2. Matching nodes are highlighted.
3. Collapsed ancestors expand enough to reveal the current match.
4. User jumps between matches with keyboard or toolbar buttons.
5. User copies the current node path as JSON Pointer, dot path, or YAML path.

## 6. View modes

The view should support three modes.

### Tree mode

Tree mode is the default. It displays a structured outline with inline editing controls.

Required features:

- Expand/collapse per node.
- Expand/collapse all.
- Expand to depth: 1, 2, 3, all.
- Object/map nodes show key, type, child count, and optional schema status.
- Array/sequence nodes show index, type, child count, and optional item schema status.
- Scalar nodes show editable value controls.
- Selected node shows details in the inspector.
- Context menu for structure edits.
- Search highlights matching keys, paths, and values.
- Validation errors appear inline and in a diagnostics panel.

### Source mode

Source mode displays the raw file content. It is mandatory because some YAML constructs may not be safe to edit through a normalized tree.

MVP implementation:

- Use a controlled `<textarea>` with monospace styling and syntax-error validation on change.
- Preserve exact text while in Source mode until the user applies or saves.

Preferred post-MVP implementation:

- Use CodeMirror 6 extensions available through Obsidian/external bundling.
- Add JSON/YAML syntax highlighting, bracket matching, folding, search, lint gutters, and line diagnostics.

### Split mode

Split mode shows source and tree together.

MVP:

- Optional. Can be deferred.

Target behavior:

- Left side: Tree.
- Right side: Source.
- Selecting a tree node scrolls source to its approximate location.
- Selecting a source range can highlight the nearest node when source mapping exists.

## 7. Layout

The editor should fill the Obsidian pane height, like the CSV reference.

Recommended layout:

- Top toolbar: file status, mode switch, search, expand/collapse actions, add root/action menu, save button.
- Main content:
  - Tree area: virtualized row list.
  - Optional right inspector: selected node details, validation, schema, YAML metadata.
- Bottom status bar inside the view: parse status, validation count, save status, format, document size.

Avoid large marketing-style panels. This is an operational editor, so density and predictable controls matter more than decorative layout.

### Top toolbar controls

Left group:

- Mode segmented control: `Tree`, `Source`, `Split`.
- YAML document selector if multiple documents exist.
- Breadcrumb for selected path.

Middle group:

- Search input.
- Previous result.
- Next result.
- Filter toggle.

Right group:

- Expand depth menu.
- Format menu.
- Undo.
- Redo.
- Save or Save now.
- More menu.

Toolbar labels should be short:

- `Tree`
- `Source`
- `Split`
- `Search`
- `Save`
- `Save now`
- `Expand all`
- `Collapse all`
- `Format`

Use Obsidian/lucide-style icon buttons where icons are familiar. Provide tooltips for icon-only controls.

## 8. Tree row design

Each row is a stable-height flex row.

Columns:

1. Gutter: depth indentation and disclosure arrow.
2. Key/index: editable key for object/map children, read-only index for array/sequence items.
3. Type: compact type pill or icon.
4. Value preview/editor.
5. Metadata: child count, comment marker, anchor/alias label, validation icon.
6. Row actions on hover/focus.

Visual details:

- Use Obsidian theme variables only.
- Do not hard-code light/dark colors except transparent overlays derived from theme variables.
- Use 8px or less border radius.
- Maintain stable row height in browse mode.
- Let expanded multiline values open an editor popover or modal instead of making the row jump.
- Highlight selected rows with `var(--interactive-accent)` at low opacity.
- Highlight search matches in key and value text.

### Node type display

Type labels:

- `object`
- `array`
- `string`
- `number`
- `boolean`
- `null`
- `map`
- `seq`
- `alias`
- `tagged`
- `unknown`

JSON uses `object` and `array`. YAML can use `map`, `seq`, and tagged variants.

### Scalar editing controls

String:

- Inline text input for short strings.
- Multiline modal for strings containing newlines or longer than a setting-defined threshold.
- Escape closes without saving.
- Enter saves for single-line input.

Number:

- Text input with numeric validation.
- Preserve integer vs decimal display if possible.
- Reject invalid numeric text before committing.

Boolean:

- Toggle or dropdown with `true` and `false`.

Null:

- Read-only `null` chip with type-convert action.

YAML special scalars:

- Show block scalar style (`|`, `>`) in metadata.
- Use multiline modal for block scalar content.
- Preserve block style on save when possible.

## 9. Core operations

### Selection

- Click row: select node.
- Double-click scalar value: edit.
- Enter: edit selected scalar or expand selected container.
- Escape: cancel edit or clear transient UI.
- Arrow up/down: move selection.
- Arrow left: collapse selected container or move to parent.
- Arrow right: expand selected container or move to first child.
- Home/End: first/last visible row.
- Page up/Page down: move by viewport.

### Expand/collapse

- Click disclosure arrow toggles the node.
- `*` or toolbar action expands selected subtree.
- `Alt+ArrowLeft` collapses all descendants of selected node.
- `Alt+ArrowRight` expands selected subtree to configured depth.
- Expanded state is stored per file path and node path in plugin data.

### Add operations

Object/map:

- Add property.
- Add property before selected key.
- Add property after selected key.
- Add child from schema suggested properties.

Array/sequence:

- Add item.
- Insert item before.
- Insert item after.

Root:

- Replace empty file with object, array, string, number, boolean, or null.
- For YAML, create a mapping document by default.

### Delete operations

- Delete selected node.
- Confirm if deleting a container with descendants.
- Delete key and value together for map/object entries.
- In arrays/sequences, subsequent indices update automatically.

### Duplicate operations

- Duplicate selected property/item after itself.
- For object/map entries, default duplicate key should be suffixed, for example `nameCopy` or `name_2`, then immediately enter key edit mode.
- For arrays/sequences, duplicate item after itself.

### Move/reorder operations

- Move up/down within the same parent.
- Drag rows within the same parent.
- Dragging between compatible parents is a later enhancement.
- Object/map key order should be preserved in serialized output.
- Array/sequence item order must be preserved.

### Type conversion

Provide a type menu for each node:

- Convert to string.
- Convert to number.
- Convert to boolean.
- Convert to null.
- Convert to object/map.
- Convert to array/sequence.

Conversion rules:

- String to number only if parseable.
- String to boolean only for exact `true` or `false`, case-insensitive only if user confirms.
- Container to scalar requires confirmation because descendants are discarded.
- Scalar to container creates empty object/map or array/sequence.

### Key editing

Object/map key editing:

- Inline key input.
- Prevent empty key by default for JSON.
- Allow empty YAML key only if parser supports safe round-trip, otherwise block with a diagnostic.
- Warn on duplicate keys.
- In JSON, duplicate keys should be treated as invalid.
- In YAML, duplicate keys should be warned because behavior can be ambiguous.

## 10. Clipboard

Required copy formats:

- Copy value as JSON.
- Copy value as YAML.
- Copy path as JSON Pointer.
- Copy path as dot path.
- Copy key.
- Copy raw subtree text when source range is available.

Paste behavior:

- Pasting valid JSON into a selected value replaces that value.
- Pasting valid YAML into YAML file replaces selected value when parseable as a node.
- Plain text paste into scalar string edits the string.
- Pasting multiple lines into a scalar string opens multiline editor.
- Paste into object/map should offer `replace selected node` or `add as child` when ambiguous.
- Paste into array/sequence should offer `replace selected item` or `insert after`.

Clipboard operations should degrade gracefully if the browser clipboard API is unavailable.

## 11. Search and filter

Search must cover:

- Keys.
- Values.
- Full paths.
- Type names.
- YAML anchors.
- YAML aliases.
- YAML comments if enabled in settings.

Search modes:

- Highlight mode: preserve full tree, highlight matches, auto-expand ancestors for current match.
- Filter mode: show only matching nodes plus ancestors.

Search options:

- Case sensitive toggle.
- Regex toggle.
- Include values toggle.
- Include comments toggle.

Result navigation:

- `Enter` in search moves to next match.
- `Shift+Enter` moves to previous match.
- Current match appears in status: `3 of 12`.
- Clearing search restores previous expanded state.

## 12. Validation

### Syntax validation

JSON:

- Parse errors show file-level diagnostics with message and approximate location.
- Invalid JSON blocks Tree mode edits until fixed in Source mode.
- Empty file should be valid as an editable empty document state, not an immediate fatal error.

YAML:

- Parse errors show diagnostics per document.
- Multi-document files should parse into document tabs even if one document has errors, when possible.
- Unknown tags should be displayed and preserved if the parser can parse them.

### Semantic validation

Rules independent of schema:

- Duplicate JSON keys are errors.
- Duplicate YAML mapping keys are warnings unless a strict setting makes them errors.
- Unsupported YAML constructs are warnings with Source mode fallback.
- Numeric values outside JavaScript safe integer range are warnings. They should be preserved as strings or YAML scalar nodes if exact numeric preservation cannot be guaranteed.

### JSON Schema validation

Use `ajv` for schema validation in the browser bundle.

Supported schema sources:

- No schema.
- Schema file in the vault.
- Schema pasted/stored in plugin settings.
- Schema URI from `$schema` only if remote schema fetching is explicitly enabled.

Schema-derived UI:

- Type mismatch diagnostics on affected nodes.
- Missing required properties shown on parent object/map.
- Enum values rendered as dropdown choices.
- String format hints.
- Number min/max hints.
- Property descriptions in inspector.
- `Add property` suggestions for known schema properties.
- Defaults shown as insertable suggestions, not silently applied.

Privacy requirement:

- Remote schema fetching must be disabled by default.
- If enabled, settings must disclose that schema URLs may be requested over the network.
- Vault content must never be sent to remote services for validation.

## 13. YAML-specific behavior

YAML is not just JSON with comments. The editor must represent and preserve YAML features deliberately.

### Multi-document YAML

- Detect `---` document separators.
- Show document selector when more than one document exists.
- Allow add document.
- Allow delete document with confirmation.
- Allow rename labels only in UI state, not file content.
- Save all documents back with separators preserved where possible.

### Comments

Display modes:

- Compact: comment marker icon in row metadata.
- Expanded: render comments as muted rows above/next to nodes.
- Inspector: show before/inline/end comments for selected node.

Editing:

- Add/edit/remove comment before node.
- Add/edit/remove inline comment.
- Preserve comments on normal value edits.
- If an operation would drop comments, warn before committing.

### Anchors and aliases

Display:

- Anchored node shows `&anchorName`.
- Alias node shows `*anchorName`.
- Inspector shows target path if resolvable.

Operations:

- Rename anchor.
- Copy anchor name.
- Jump from alias to anchor target.
- Editing alias target updates all aliases through normal YAML semantics.

Restrictions:

- Deleting an anchored node with aliases requires confirmation and should show affected aliases.
- Converting alias nodes should be explicit. The user can replace alias with dereferenced copy or scalar value.

### Tags

- Show tag label in row metadata, for example `!Ref`.
- Preserve unknown tags.
- Let users edit tag text in inspector only if parser can safely serialize it.
- Do not interpret cloud-formation-specific or other domain-specific tags in v1.

### Merge keys

- Show YAML merge keys `<<` as special mapping rows.
- Preserve them.
- Warn that editing merged values may not modify the source anchor.
- Schema validation should operate on resolved values when possible, but source edits should target original nodes.

### Scalar style preservation

When editing scalar content:

- Preserve quoted vs plain style when safe.
- Preserve block literal/folded style for multiline strings.
- Preserve explicit tags.
- If style must change, mark the save as normalized and show this in the save preview/status.

## 14. Data model

Use a document adapter interface so JSON and YAML can share the UI while keeping parser-specific preservation logic.

```ts
export type DataFormat = "json" | "yaml";

export type DataPathSegment =
	| { type: "key"; key: string }
	| { type: "index"; index: number }
	| { type: "document"; index: number };

export interface DataPath {
	format: DataFormat;
	segments: DataPathSegment[];
}

export type DataNodeKind =
	| "object"
	| "array"
	| "map"
	| "seq"
	| "scalar"
	| "alias"
	| "tagged"
	| "unknown";

export interface TreeNode {
	id: string;
	path: DataPath;
	parentId: string | null;
	depth: number;
	kind: DataNodeKind;
	key: string | null;
	index: number | null;
	valueType: "string" | "number" | "boolean" | "null" | "object" | "array" | "map" | "seq" | "alias" | "unknown";
	valuePreview: string;
	childCount: number;
	expandable: boolean;
	metadata: NodeMetadata;
	diagnostics: NodeDiagnostic[];
}
```

`id` must be stable across re-renders. Prefer canonical path plus document version. Do not use array index alone because reordering changes it.

### Adapter interface

```ts
export interface DataDocumentAdapter {
	format: DataFormat;
	parse(source: string): ParseResult;
	serialize(document: ParsedDocument, options: SerializeOptions): SerializeResult;
	buildTree(document: ParsedDocument, options: BuildTreeOptions): TreeNode[];
	getNode(document: ParsedDocument, path: DataPath): unknown;
	applyOperation(document: ParsedDocument, operation: DataOperation): OperationResult;
	getSourceRange(document: ParsedDocument, path: DataPath): SourceRange | null;
	copySubtree(document: ParsedDocument, path: DataPath, format: DataFormat): string;
}
```

The UI should never mutate parser-specific AST objects directly. It should dispatch typed operations and let the adapter perform safe changes.

### Operation model

```ts
export type DataOperation =
	| { type: "set-value"; path: DataPath; value: StructuredValue }
	| { type: "rename-key"; path: DataPath; nextKey: string }
	| { type: "insert-child"; parentPath: DataPath; position: InsertPosition; key?: string; value: StructuredValue }
	| { type: "delete-node"; path: DataPath }
	| { type: "duplicate-node"; path: DataPath }
	| { type: "move-node"; path: DataPath; direction: "up" | "down" }
	| { type: "convert-node"; path: DataPath; nextType: StructuredValueType }
	| { type: "edit-comment"; path: DataPath; commentKind: "before" | "inline"; value: string }
	| { type: "rename-anchor"; path: DataPath; nextAnchor: string };
```

Every operation result should include:

- Next parsed document.
- Next source text if serialization happened.
- Diagnostics.
- Whether formatting was preserved or normalized.
- A user-facing warning if the operation is potentially lossy.

## 15. Parser and serialization choices

### JSON adapter

Recommended libraries:

- Native `JSON.parse` for baseline parsing.
- `json-source-map` or equivalent for JSON Pointer to source locations.
- `ajv` for JSON Schema validation.

JSON serialization:

- Use `JSON.stringify(value, null, indentation)` for v1.
- Indentation setting: 2 spaces by default, configurable.
- Preserve trailing newline based on setting or original file.
- Do not support comments in strict JSON mode.

Optional future support:

- JSONC mode for `.jsonc` if added later.
- Surgical source patching to preserve original spacing around edited nodes.

### YAML adapter

Recommended library:

- Use the `yaml` npm package because it exposes document-level parsing and supports comments, ranges, anchors, aliases, tags, and multi-document handling.

YAML serialization:

- Parse with `parseAllDocuments`.
- Keep `Document` objects as the canonical editable model.
- Apply operations to AST nodes.
- Serialize with document APIs.
- Preserve comments and anchors where supported by AST operations.
- Keep an adapter-level `lossiness` flag for operations that require reconstructing a subtree from plain JS data.

YAML parse options:

- Keep CST/source ranges if available and practical.
- Use strict enough parsing to report duplicate keys and invalid aliases.
- Support YAML 1.2 defaults unless the library requires explicit compatibility options.

## 16. State management

Recommended React state:

- `sourceText`: current source string.
- `parsed`: parsed adapter document or parse error state.
- `format`: `json` or `yaml`.
- `mode`: `tree`, `source`, or `split`.
- `selectedPath`: current `DataPath`.
- `expandedPaths`: `Set<string>`.
- `visibleRows`: flattened tree rows derived from parsed document and expanded paths.
- `searchState`: query, options, results, current index.
- `diagnostics`: parse/schema/semantic diagnostics.
- `dirty`: whether memory differs from disk.
- `saving`: save status.
- `undoStack` and `redoStack`.

Persisted UI state:

- Last mode.
- Last expanded depth default.
- Per-file expanded paths, capped by LRU limit.
- Per-file selected path, optional.
- Search settings.

Do not store file contents in plugin settings.

## 17. Saving behavior

Settings:

- Auto-save: default `true`.
- Auto-save delay: default `500ms`, range `100-3000ms`.
- Save on blur: default `false`.
- Confirm lossy YAML operations: default `true`.
- Format on save: default `false` for YAML, `true` for JSON if tree edits normalize source.

Save flow:

1. User edits through tree or source.
2. Editor updates in-memory document.
3. Editor validates syntax and schema.
4. If auto-save is enabled and document has no fatal parse errors, debounce save.
5. On save, serialize through adapter.
6. Before writing, optionally compare current disk content if external changes were detected.
7. Use `app.vault.modify(file, nextText)`.
8. Update save status and clear dirty flag.

External file changes:

- Listen to vault modify events for the active file.
- If file changed externally and local editor is clean, reload.
- If file changed externally and local editor is dirty, show conflict banner with actions:
  - Reload from disk.
  - Keep local and overwrite.
  - Copy local text.

Fatal parse errors:

- Source mode edits can be saved only if setting `allow saving invalid source` is enabled.
- Tree mode cannot save invalid parsed structure.
- Default should be to block invalid saves and show diagnostics.

## 18. Undo and redo

MVP:

- Maintain operation history for tree edits.
- `Cmd/Ctrl+Z` and `Cmd/Ctrl+Shift+Z` or `Cmd/Ctrl+Y`.
- Clear redo stack on new operation.
- Store compact snapshots of serialized source for reliability.

Target:

- Operation-based undo for smaller memory footprint.
- Source mode undo delegated to CodeMirror/textarea.
- Cross-mode undo should remain predictable: source edits become one history checkpoint when applied to tree.

## 19. Settings

Settings tab sections:

### General

- Default mode: Tree, Source, Split.
- Auto-save toggle.
- Auto-save delay slider.
- Remember expanded nodes per file toggle.
- Default expand depth dropdown.

### JSON

- Indentation: 2 spaces, 4 spaces, tab.
- Sort object keys on format toggle. Default off.
- Enforce strict JSON toggle. Default on.
- Trailing newline toggle.

### YAML

- Preserve comments toggle. Default on.
- Show comments in tree toggle. Default off.
- Show anchors and aliases toggle. Default on.
- Confirm lossy operations toggle. Default on.
- Duplicate key policy: Warn, Error.

### Schema validation

- Enable schema validation toggle.
- Schema mapping table:
  - File glob.
  - Schema file path or URI.
- Allow remote schema fetching toggle. Default off.
- Clear schema cache button.

### Advanced

- Large file warning threshold.
- Virtualization row overscan.
- Maximum stored per-file UI states.
- Allow saving invalid source toggle. Default off.

## 20. Commands

Register stable commands:

- `open-tree-editor`: Open current JSON/YAML file in tree editor.
- `toggle-source-mode`: Toggle Tree/Source mode.
- `expand-all`: Expand all nodes in active data editor.
- `collapse-all`: Collapse all nodes in active data editor.
- `focus-search`: Focus tree search.
- `add-property`: Add property to selected object/map.
- `add-item`: Add item to selected array/sequence.
- `copy-path`: Copy selected node path.
- `format-document`: Format current document.
- `save-data-file`: Save active data editor file.

Command names:

- `Open in data editor`
- `Toggle source mode`
- `Expand all`
- `Collapse all`
- `Focus search`
- `Add property`
- `Add item`
- `Copy path`
- `Format document`
- `Save data file`

## 21. Keyboard shortcuts

The plugin should implement behavior even if no global hotkeys are assigned.

Tree navigation:

- `ArrowUp`: previous visible row.
- `ArrowDown`: next visible row.
- `ArrowLeft`: collapse or parent.
- `ArrowRight`: expand or first child.
- `Enter`: edit scalar or toggle container.
- `Escape`: cancel edit or close popup.
- `Tab`: move focus through row controls.

Editing:

- `Cmd/Ctrl+Enter`: commit multiline edit.
- `Delete` or `Backspace`: delete selected node after confirmation if needed.
- `Cmd/Ctrl+D`: duplicate selected node.
- `Cmd/Ctrl+C`: copy selected value.
- `Cmd/Ctrl+X`: cut selected node.
- `Cmd/Ctrl+V`: paste at selected node.
- `Cmd/Ctrl+Z`: undo.
- `Cmd/Ctrl+Shift+Z`: redo.

Search:

- `Cmd/Ctrl+F`: focus search.
- `Enter`: next search result.
- `Shift+Enter`: previous search result.

Accessibility requirement:

- All operations available by keyboard must also be available through visible toolbar or context menu controls.

## 22. Context menus

Row context menu:

- Edit value.
- Rename key.
- Add property.
- Add item.
- Insert before.
- Insert after.
- Duplicate.
- Delete.
- Move up.
- Move down.
- Convert type.
- Copy value as JSON.
- Copy value as YAML.
- Copy path.
- Copy raw subtree.
- Edit comment. YAML only.
- Rename anchor. YAML only.
- Jump to anchor target. YAML alias only.

Empty tree context menu:

- Create object/map.
- Create array/sequence.
- Paste as root.

## 23. Inspector panel

Inspector fields:

- Path.
- Type.
- Value preview.
- Child count.
- Source location if available.
- Validation diagnostics.
- Schema description.
- Schema constraints.
- YAML comments.
- YAML anchor.
- YAML alias target.
- YAML tag.

Inspector actions:

- Copy path.
- Copy value.
- Edit multiline value.
- Edit comment.
- Open source at node.

The inspector should be collapsible. On narrow mobile panes, it should become a drawer/modal instead of consuming permanent width.

## 24. Performance requirements

Targets:

- Files up to 1 MB should open interactively without warning.
- Files between 1 MB and 5 MB should open with virtualization and may show a size notice.
- Files above the configured threshold should ask whether to open in Source mode first.
- Tree flattening should be memoized by parsed document version and expanded path set.
- Render only visible rows with virtualization.
- Search should debounce input by 150-250ms.
- Schema validation should debounce by 300-500ms.
- Auto-save should debounce by configured delay.

Implementation notes:

- Use a flattened tree array for rendering.
- Avoid recursive React components for the visible tree.
- Avoid parsing on every keystroke while inline scalar editing is active; parse/validate on commit.
- For Source mode, debounce parse after text changes.
- Cache schema validators by schema URI/path and content hash.

## 25. Accessibility

Tree container:

- Use `role="tree"` or a grid/treegrid pattern if columns are semantically exposed.
- Rows use `role="treeitem"` with `aria-expanded` for containers.
- Track `aria-level`, `aria-posinset`, and `aria-setsize` when practical.
- Inline editors have labels tied to key/path.
- Validation icons have text alternatives.
- Search result status should be announced through polite live region.

Focus:

- Selected row must have visible focus.
- Opening a modal moves focus into it.
- Closing a modal restores focus to the selected row.
- Context menu keyboard navigation should follow common menu semantics.

## 26. Error handling

Show errors in three places:

- Inline row marker when tied to a node.
- Diagnostics panel/list.
- Bottom status when file-level.

Diagnostic model:

```ts
export interface NodeDiagnostic {
	id: string;
	severity: "error" | "warning" | "info";
	source: "parser" | "schema" | "semantic" | "operation";
	message: string;
	path?: DataPath;
	range?: SourceRange;
}
```

Error copy should be short and actionable:

- `Expected a value after this key.`
- `Duplicate key "name".`
- `This value must be a number.`
- `Deleting this anchor affects 3 aliases.`
- `This YAML tag is preserved but cannot be edited visually.`

## 27. Architecture

Recommended file layout:

```text
src/
  main.ts
  settings.ts
  view/
    DataEditorView.tsx
    viewTypes.ts
  app/
    DataEditorApp.tsx
    editorState.ts
    useAutoSave.ts
    useFileConflict.ts
    useKeyboardNavigation.ts
  adapters/
    DataDocumentAdapter.ts
    jsonAdapter.ts
    yamlAdapter.ts
  model/
    path.ts
    tree.ts
    operations.ts
    diagnostics.ts
    schema.ts
  components/
    Toolbar.tsx
    TreePane.tsx
    TreeRow.tsx
    ScalarEditor.tsx
    ContextMenu.tsx
    Inspector.tsx
    SearchBox.tsx
    DiagnosticsPanel.tsx
    SourcePane.tsx
    Modals.tsx
  schema/
    schemaRegistry.ts
    ajvValidator.ts
  utils/
    clipboard.ts
    debounce.ts
    ids.ts
    sourceRanges.ts
  styles/
    data-editor.css
```

For this repo, importing CSS can be handled either through root `styles.css` or bundled component CSS. The existing Obsidian release artifact expects top-level `styles.css`, so centralizing plugin styles there is simplest.

### `main.ts`

Responsibilities:

- Load settings.
- Register data editor view.
- Register extensions `json`, `yaml`, `yml`.
- Register commands.
- Add settings tab.
- Save settings.

No parser logic, UI logic, or operation logic should live in `main.ts`.

### `DataEditorView`

Responsibilities:

- Extend `FileView`.
- Read file content in `onLoadFile`.
- Detect format from extension.
- Mount React root.
- Pass `initialSource`, `format`, settings, and save callback to app.
- Unmount React root in `onUnloadFile`.
- Use `app.vault.modify` for saves.
- Register file change listeners if conflict handling lives at view level.

### `DataEditorApp`

Responsibilities:

- Own UI state.
- Coordinate adapter parse/serialize operations.
- Render toolbar, tree/source/split mode, inspector, diagnostics, modals.
- Dispatch operations.
- Trigger auto-save.

## 28. Dependency plan

Current target repo is still the sample plugin and does not include React. The CSV reference already uses React successfully. Recommended dependencies:

Runtime:

- `react`
- `react-dom`
- `yaml`
- `ajv`
- `json-source-map` or maintained equivalent
- Optional: `@tanstack/react-virtual` for tree virtualization

Dev:

- `@types/react`
- `@types/react-dom`

Avoid:

- Monaco as a required v1 dependency. It adds worker/bundling complexity and is heavy for an Obsidian plugin.
- Electron/Node APIs. Keep mobile compatibility.
- Remote-service SDKs. Validation must run locally.

Build changes:

- Add TSX support to `tsconfig.json` include.
- Add `jsx: "react-jsx"` to compiler options.
- Add esbuild loaders for `.tsx`, `.ts`, and optionally `.css`.
- Keep Obsidian and CodeMirror packages external, matching the CSV reference.

## 29. Styling

Use top-level `styles.css` with classes prefixed by `.data-editor-`.

Required base classes:

- `.data-editor-view`
- `.data-editor-container`
- `.data-editor-toolbar`
- `.data-editor-tree`
- `.data-editor-row`
- `.data-editor-row-selected`
- `.data-editor-disclosure`
- `.data-editor-key`
- `.data-editor-value`
- `.data-editor-type`
- `.data-editor-metadata`
- `.data-editor-context-menu`
- `.data-editor-inspector`
- `.data-editor-diagnostics`
- `.data-editor-source`
- `.data-editor-modal`

Theme variables:

- `var(--background-primary)`
- `var(--background-primary-alt)`
- `var(--background-secondary)`
- `var(--background-modifier-border)`
- `var(--background-modifier-hover)`
- `var(--text-normal)`
- `var(--text-muted)`
- `var(--text-error)`
- `var(--text-warning)`
- `var(--interactive-normal)`
- `var(--interactive-hover)`
- `var(--interactive-accent)`

## 30. Security and privacy

- Do not execute code from JSON/YAML values.
- Do not load remote schemas unless user opts in.
- Do not send vault contents to any service.
- Do not use telemetry.
- Do not access files outside the vault.
- When loading schema files, restrict file picker/path resolution to vault files.
- Treat pasted text as data only.
- Sanitize rendered text through React escaping. Do not use `dangerouslySetInnerHTML`.

## 31. Mobile behavior

Must work on mobile unless explicitly changed:

- No Electron APIs.
- Touch-friendly row height setting.
- Context menu accessible through long-press or row action button.
- Inspector becomes bottom sheet/drawer.
- Toolbar wraps cleanly.
- Large files warn earlier on mobile.

## 32. Testing plan

### Unit tests

JSON adapter:

- Parse object/array/scalar root.
- Parse invalid JSON with diagnostic.
- Set scalar value.
- Rename key.
- Insert/delete/duplicate/move object properties.
- Insert/delete/duplicate/move array items.
- Serialize with configured indentation.
- Path conversion to JSON Pointer and dot path.

YAML adapter:

- Parse mapping, sequence, scalar root.
- Parse multi-document file.
- Preserve comments on scalar edit.
- Preserve anchors and aliases.
- Display unknown tags.
- Rename key.
- Insert/delete sequence item.
- Warn on duplicate keys.
- Preserve block scalar style where possible.

Operations:

- Container to scalar conversion confirms lossiness.
- Array index paths update after deletion.
- Duplicate key collision creates warning or immediate rename state.
- Undo/redo restores source text and selected path.

Search:

- Match keys.
- Match values.
- Match paths.
- Regex mode.
- Filter mode keeps ancestors.

Schema:

- Required property diagnostic.
- Type mismatch diagnostic.
- Enum suggestions.
- Local vault schema mapping.
- Remote schema disabled by default.

### Component tests

- Tree row renders disclosure for containers.
- Inline scalar edit commits on Enter.
- Escape cancels edit.
- Context menu actions call correct operations.
- Search input focuses and navigates results.
- Diagnostics panel selects node on click.

### Manual Obsidian tests

- Open `.json`, `.yaml`, `.yml`.
- Switch modes.
- Auto-save and manual save.
- Disable and re-enable plugin without leaked listeners.
- Theme: light and dark.
- Mobile-sized pane.
- File modified externally while editor dirty.
- Invalid source file workflow.

### Build verification

Run:

```bash
npm run build
npm run lint
```

The build must produce top-level `main.js` for local testing, but `main.js` should not be committed unless release process explicitly requires it.

## 33. Acceptance criteria

v1 is complete when:

- Opening `.json`, `.yaml`, and `.yml` files uses the data editor view.
- Valid JSON and YAML render as collapsible trees.
- Invalid documents show diagnostics and Source mode fallback.
- Users can edit scalar values, keys, object/map children, and array/sequence items.
- Users can add, delete, duplicate, and move nodes within a parent.
- Users can search by key, value, and path.
- Users can copy paths and subtree values.
- YAML comments, anchors, aliases, tags, and multi-document structure are displayed and preserved for supported operations.
- Auto-save and manual save work.
- Settings persist.
- The plugin builds with `npm run build`.
- No network requests are made by default.
- `main.ts` remains minimal and feature logic lives in modules.

## 34. Implementation phases

### Phase 0: Convert sample repo to real plugin shell

- Update package metadata.
- Update manifest metadata.
- Add React/ReactDOM and TSX build support.
- Replace sample `main.ts` with minimal plugin lifecycle.
- Add settings model and settings tab.
- Add `DataEditorView`.
- Register `json`, `yaml`, and `yml`.

Deliverable: opening target files shows a placeholder data editor view with source text and save button.

### Phase 1: JSON tree MVP

- Implement JSON adapter.
- Implement tree flattening.
- Implement expand/collapse.
- Implement scalar editing.
- Implement object/array add/delete/duplicate/move.
- Implement JSON serialization.
- Implement search.
- Implement auto-save.

Deliverable: practical JSON GUI editor.

### Phase 2: YAML tree MVP

- Implement YAML adapter with `yaml` package.
- Parse all documents.
- Render mappings, sequences, scalars.
- Show comments, anchors, aliases, tags.
- Implement safe scalar/key/item edits.
- Preserve YAML metadata for supported operations.
- Add lossy operation warnings.

Deliverable: practical YAML GUI editor for common files.

### Phase 3: Validation and schema

- Add syntax diagnostics model.
- Add semantic duplicate key diagnostics.
- Add AJV schema registry.
- Add local vault schema mappings.
- Add schema-derived inspector information and enum dropdowns.

Deliverable: schema-aware data editor with local validation.

### Phase 4: Source and split polish

- Improve Source mode with CodeMirror or robust textarea behavior.
- Add source location mapping.
- Add Split mode.
- Add open source at node.
- Add source diagnostics locations.

Deliverable: tree/source workflows feel connected.

### Phase 5: Performance and release hardening

- Add virtualization if not already present.
- Add large-file warnings.
- Add conflict handling.
- Add accessibility pass.
- Add mobile layout pass.
- Add tests.
- Update README.

Deliverable: release-ready plugin.

## 35. Open decisions

1. Should the plugin id be `data-editor`, `json-yaml-editor`, or the current folder name `obsidian-data-editor`? Recommendation: `data-editor` if unreleased.
2. Should `.jsonc` be supported in v1? Recommendation: no, keep strict JSON first.
3. Should Source mode use textarea in v1 or CodeMirror immediately? Recommendation: textarea for MVP, CodeMirror after tree editing is solid.
4. Should remote schema fetching exist in v1? Recommendation: no, local schemas only; add remote later with explicit opt-in.
5. How much YAML comment editing should ship in v1? Recommendation: display and preserve comments in v1, edit comments in v1.1 if it slows core editing.

