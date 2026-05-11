# Source mode is always reachable; the GUI is not the source of truth

The tree, source, and split modes are all first-class — switchable from the toolbar at any time, with no setting to disable. CodeMirror 6 source view edits the same `source` string that the tree edits round-trip through; both modes write into the same `dispatch` path in `DataEditorApp`.

The bet: power users editing JSON / YAML / Kubernetes manifests / Hugo configs trust a visual editor *more* if they can verify or escape to the raw text whenever they want. Trapping a user inside a GUI that cannot represent an unusual construct (a YAML custom tag, a malformed JSON they're mid-fixing, a comment they wrote elsewhere) is the fastest way to lose them.

The trade-off is real: maintaining sync between the two representations costs code (parse on source change, re-serialize on tree change, debounced auto-save, parse-error gating shared by both). Split mode adds a third state (both visible) that has to stay coherent. The cost is accepted because the alternative — making source mode hidden or opt-in — would change the product from "a better editor for data files" into "a tree GUI that sometimes works".

A consequence: saving is blocked while the source has parse errors (covered by ADR 0004 if filed). The two ADRs are paired — the escape hatch only works if the editor doesn't silently mutate unparseable input.
