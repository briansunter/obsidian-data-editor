# Prevent dangling aliases when deleting an anchored node

Status: ready-for-agent

`yamlAdapter.applyOperation` case `delete-node` (`src/adapters/yamlAdapter.ts:435`) calls `hasAliasReferences(doc, removed)` and, if any alias in the document points at the removed node's anchor, emits a `warning` diagnostic — *and proceeds with the delete*. The resulting document has `*foo` aliases pointing at a missing anchor; on the next parse, `yaml` raises an error and the document becomes unrecoverable through the tree UI (user must edit source manually).

## Why this is wrong

A diagnostic warning is easy to miss (it shows up in the diagnostics panel, but the tree still updates and auto-save fires). The delete should be either prevented or made safe.

## Fix — proposed behavior

Detect alias references *before* mutating, and return `lossiness: { level: "warn", reason: "Deleting <key> will break N alias reference(s) in this document" }`. The existing lossiness-confirm flow takes over from there: the user sees the modal and can cancel; if they proceed, the in-place mutation gets discarded via the `parseEpoch` rollback mechanism.

Optionally (behind a setting `autoInlineAliasesOnAnchorDelete`, default off): when proceeding, walk the document and replace each `*foo` alias with an inline copy of the node *before* deleting the anchor. This preserves the document's semantic value at the cost of expanding the YAML.

## Acceptance

- Deleting an anchored node with one alias reference triggers the lossy-edit confirm (or modal, per the sibling issue).
- Cancelling leaves the document unchanged.
- Proceeding without auto-inline produces a parseable document only if the user explicitly opts in; otherwise the operation is blocked.
- Smoke test: create a YAML doc with `&foo` anchor and one `*foo` alias; attempt delete; verify the lossiness signal fires.

## Out of scope

- Detecting *external* alias references (across multiple YAML documents in the same file — covered separately if it turns out to matter).
- Editing aliases as a separate operation.
