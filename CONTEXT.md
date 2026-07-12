# Obsidian Data Editor

A visual + source editor for structured data files (`.json`, `.yaml`, `.yml`) inside Obsidian. The product promise: edit nested data without losing fidelity (comments, anchors, multi-document YAML), and never trap the user behind a GUI — source mode is always one click away.

## Language

**Document**:
A single parsed structured-data value, owned by one **Adapter**. For YAML, a file may contain multiple **Documents** (multi-doc); for JSON, exactly one. Distinct from a "file" — a file *contains* one or more **Documents**.
_Avoid_: File, content, payload.

**Adapter** (`DataDocumentAdapter`):
The format-specific implementation of parse / serialize / `buildTree` / `getValue` / `applyOperation`. All editor components talk only to the **Adapter** interface; `pickAdapter(format)` selects between `jsonAdapter` and `yamlAdapter`.
_Avoid_: Driver, backend, handler.

**Path** (`DataPath`):
A list of segments (`key`, `index`, or `document`) that locates a node inside a **Document**. Has three canonical encodings: an internal id (URL-encoded, collision-safe), a JSON Pointer (RFC 6901, for "copy path"), and a dot path (display only).
Because `key` segments are strings, valid YAML constructs with non-string or otherwise ambiguous mapping keys are deliberately source-only (`ParsedDocument.treeSupported === false`).
_Avoid_: Pointer, location, address (each is overloaded with a specific encoding).

**Operation** (`DataOperation`):
A closed-set mutation request: `set-value`, `rename-key`, `insert-child`, `delete-node`, `duplicate-node`, `move-node`, `convert-node`. Every **Operation** is dispatched through `applyOperation` and produces an `OperationResult` (success/failure + diagnostics + optional **Lossiness**).
_Avoid_: Edit, mutation, change, action.

**TreeNode**:
One row in the visual tree, flattened from a **Document** via `Adapter.buildTree`. Has `id`, `path`, `depth`, `kind` (`object | array | scalar`), `valueType`, `valuePreview`, and adapter-supplied `metadata` (anchor / alias / tag / comment badges).
_Avoid_: Row, item, node (overloaded with YAML AST `Node`).

**Lossiness**:
A signal on `OperationResult` (`{ level: "warn" | "error", reason }`) that the **Operation** could not be applied without dropping comments, anchors, or styling. The UI shows a confirm prompt; cancelling simply discards the candidate **Document** returned by the **Adapter**.
_Avoid_: Warning, conflict (lossiness is specifically about preservation, not validity).

**Mode**:
The user-facing view state: `tree`, `source`, or `split`. All three operate on the same `source` string. Source mode is always reachable (ADR 0003) so unusual constructs aren't trapped behind the GUI.
_Avoid_: View, panel.

**Diagnostic** (`NodeDiagnostic`):
A parse error, parse warning, schema-validation error, or operation warning. Surfaced inline on the affected **TreeNode**, in the diagnostics panel, and in the status bar.
_Avoid_: Error, warning (use them only as `Diagnostic.severity` values).

**Anchor / Alias / Tag** (YAML only):
First-class metadata on YAML nodes — `&foo` (anchor), `*foo` (alias), `!!str` (tag). Preserved through tree edits; deleting an anchored node with live alias references is **Lossy**.
_Avoid_: Reference, pointer, type (each is overloaded elsewhere).

**Mapping** (schema):
A line of the form `pattern => path/to/schema.json` in the schema-validation setting. Patterns support `*` (non-slash) and `**` (any) — no other glob features. Schemas are vault-local by default (ADR 0005).
_Avoid_: Rule, binding, association.

## Relationships

- A file holds one or more **Documents**; each **Document** is parsed by exactly one **Adapter**.
- Every UI edit is an **Operation** dispatched through the **Adapter**; the **Adapter** returns a new **Document** and never mutates its input. YAML achieves this by cloning the active AST document before applying an **Operation**.
- The **Adapter**'s `TreeNode` projection is authoritative for search. Valid constructs that cannot produce a safe projection keep their exact source and remain editable in **Source mode**.
- An **Operation** may yield **Lossiness**; the UI prompts the user and commits only the returned candidate **Document** after confirmation.
- **TreeNodes** are derived (not stored) — recomputed from the **Document** + the `expanded` id set on each render.
- A **Mapping** binds a file glob to a vault-local schema; schema **Diagnostics** are merged with parser **Diagnostics**.

## Example dialogue

> **Dev:** "If I rename a YAML key in the tree, what happens to the comment that was attached to that key?"
> **Domain expert:** "The comment lives on the `Pair` node in the AST. Renaming mutates the key's scalar value, not the pair, so the comment stays. That's why `rename-key` returns `null` for **Lossiness** — it really is non-lossy."
>
> **Dev:** "What about converting a scalar to an array?"
> **Domain expert:** "That's an `Operation` of type `convert-node`. The AST replaces the scalar node, so any inline comment on it is dropped. The **Adapter** returns `{ level: "warn", reason: "Type conversion replaced the node" }` and the UI shows the lossy-edit prompt."
>
> **Dev:** "And if the user selects Cancel in that prompt?"
> **Domain expert:** "The **Adapter** changed only a cloned candidate AST. `DataEditorApp` keeps the original parsed **Document** and unchanged `source`, so cancellation is a simple discard rather than a rollback or re-parse."

## Flagged ambiguities

- "Node" is overloaded: YAML AST `Node` (from the `yaml` package) vs. our `TreeNode` (one row of the visual tree). Always qualify in code comments — `treeNode` or `astNode`.
- "Path" can mean a `DataPath` (internal segment list), a JSON Pointer (RFC 6901 string for copy/display), a dot path (display only), or a file path (vault file). The `Path` type alias is reserved for `DataPath`; the others are converted explicitly.
- "Reference" is avoided as a domain term — too overloaded (YAML alias source, JSON Schema `$ref`, vault file path). Use the specific term each time.
