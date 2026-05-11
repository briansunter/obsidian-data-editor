# Saves are blocked while the source has parse errors; advanced override available

Both auto-save and manual **Save now** refuse to write if the current source string fails to parse. The advanced setting `allowSavingInvalidSource` overrides the block for users who need to checkpoint mid-edit.

This pairs with ADR 0003 (source mode is always reachable). The escape hatch to raw text is only safe if the editor doesn't silently overwrite a well-formed file with garbled input — a user dropping into source mode to fix something, hitting an intermediate broken state, and then walking away to another tab must not lose the original file.

Trade-off: data safety vs. "I know what I'm doing, let me save anyway". The default biases toward safety because data files (JSON Schemas, Kubernetes manifests, frontmatter index files) are often the source of truth for downstream tooling — silently writing invalid content is the worst failure mode. The override exists because that bias is sometimes wrong (e.g. saving WIP that another editor will continue).

Implication: any new mutation path (a future TOML adapter, a bulk operation, schema-driven autofill) must go through the same parse-status gate. Do not introduce save paths that bypass the check.
