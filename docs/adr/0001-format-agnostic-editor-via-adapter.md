# Format-agnostic editor; format-specific code lives behind `DataDocumentAdapter`

The tree component, operations, search, diagnostics, and view layer speak only to the `DataDocumentAdapter` interface (`src/adapters/DataDocumentAdapter.ts`). Concrete adapters — `jsonAdapter.ts` and `yamlAdapter.ts` — own all format-specific parsing, serialization, edit semantics, and metadata (comments, anchors, aliases). Adding a new format (TOML, JSON5) means writing a new adapter, not modifying the editor.

The trade-off is one extra layer of indirection and the discipline of keeping the contract clean, in exchange for: (a) JSON-only and YAML-AST-preserving edits coexisting without conditional branches in the UI, and (b) cheap extensibility to a third format.

The abstraction was justified by YAML's complexity alone: the JSON path is straightforward, but the YAML path needs CST round-tripping and lossy-edit confirmation, which would have polluted every component if not isolated.
