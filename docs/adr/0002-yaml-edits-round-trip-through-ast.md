# YAML edits round-trip through the AST; preserve comments, anchors, aliases, tags; confirm lossy operations

YAML files are parsed via the [`yaml`](https://eemeli.org/yaml/) library's CST/AST (not as plain JS objects), and edits mutate the AST in place so comments, anchors, aliases, tags, and multi-document structure survive a save. Operations that the AST cannot preserve cleanly (type conversion, structural rewrites) prompt the user for confirmation; the prompt is toggleable in settings (`confirmLossyYamlOperations`).

The alternative — parse YAML to a JS object, edit, re-serialise — is much simpler but discards every comment and anchor in the file. That would be unacceptable for the realistic YAML this plugin targets (Kubernetes manifests, GitHub Actions workflows, Hugo configs, Obsidian frontmatter), where the comments and anchors are load-bearing.

The trade-off is a 622-LOC adapter and the maintenance burden of an AST-aware code path, accepted because data fidelity is the product promise. The lossy-edit confirmation prompt exists so users are never silently surprised when the AST genuinely cannot preserve a change.
