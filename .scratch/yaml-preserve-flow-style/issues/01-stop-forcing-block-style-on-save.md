# Stop forcing block style on every YAML save

Status: ready-for-agent

`yamlAdapter.serialize` calls `forceBlockStyle(doc.contents)` at `src/adapters/yamlAdapter.ts:137`, which walks the entire AST and sets `flow = false` on every `YAMLMap` and `YAMLSeq`. The effect: any flow-style YAML in the source file (`{name: "x", port: 80}` or `[1, 2, 3]`) is silently rewritten to block style on the first save — no prompt, no `lossiness` flag, no diagnostic. This is the biggest fidelity gap in the YAML preservation story; the plugin advertises preservation in the README but breaks it for flow-style files.

## Why this happens

The original intent was probably to make tree edits render correctly (the tree UI doesn't render flow style well). But the conversion is applied at *serialize* time to *all* nodes, including ones the user never touched.

## Fix

Remove `forceBlockStyle` from `serialize`. The `yaml` package preserves per-node `flow` state across `parse → mutate → toString`; we don't need to override it. If a specific newly-created node (e.g. `doc.createNode`) defaults to flow when the file is otherwise block, set `flow` on *that* node only.

If there is a real reason a tree edit cannot be represented within an existing flow-style container, that case should return `lossiness: { level: "warn", reason: "Edit required converting a flow-style container to block style" }` instead of mutating silently.

## Acceptance

- Open a YAML file containing both block and flow style nodes; save without editing; bytes are identical (or only differ in trailing newline).
- Edit a value inside a block-style map; flow-style siblings elsewhere in the file remain flow-style after save.
- Add `tests/smoke.ts` cases covering both scenarios.

## Out of scope

- Editing flow-style containers in the tree UI (still allowed to convert with a `lossiness` confirm).
- Auto-detection of "preferred style" for a file.
