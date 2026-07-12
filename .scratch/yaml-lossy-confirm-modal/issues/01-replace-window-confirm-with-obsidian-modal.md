# Replace `window.confirm` for lossy YAML edits with an Obsidian `Modal`

Status: ready-for-human

`DataEditorApp.tsx` uses `window.confirm()` to ask the user whether to proceed with a lossy YAML operation (per `CLAUDE.md`). Three problems:

1. **Blocking dialog** — the native `confirm()` blocks the renderer thread and is inconsistent with Obsidian's UX (everything else uses themed `Modal`s).
2. **No detail** — the prompt shows only the reason string from `lossiness.reason`. Users can't see *what* would be lost.
3. **Trend away from native dialogs** — Chromium is deprecating modal dialogs from sandboxed contexts; relying on `confirm()` is on a long-term decline path.

## Why human

This is a UX design call (modal copy, layout, whether to show a diff preview, whether to remember "always confirm / always allow / always cancel"). An AFK agent shouldn't pick the visual treatment.

## Suggested shape

- A `LossyEditModal extends Modal` with:
  - The operation summary (e.g. "Convert `port` from number to string")
  - The `lossiness.reason` text
  - Optional: a small `before / after` snippet of the affected region's serialized YAML (cheap because we already have the AST)
  - Buttons: **Proceed**, **Cancel**, and a checkbox **Don't ask again for this kind of edit** (granular by `lossiness.reason` category)
- Returns a `Promise<boolean>` to mirror the current `confirm()` signature.
- The `confirmLossyYamlOperations` setting becomes per-category (currently it's a single boolean).

## Out of scope

- The rollback mechanism (`parseEpoch` bump) — keep that as-is, just swap the prompt.
- JSON-side lossiness (the JSON adapter has no lossy operations today).
