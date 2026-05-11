# JSON Schemas are vault-local by default; remote resolution is opt-in

Schema mappings are `pattern => path/to/schema.json`, with paths resolved through the `loadVaultFile` callback rather than `fetch`. AJV compiles against the loaded bytes (draft-07 + `ajv-formats`). The plugin makes no network requests on the default path.

The default is local for three reasons:

- **Privacy.** A vault may contain confidential data files. Resolving `$ref` over HTTPS leaks the schema URL (and indirectly the file pattern that triggered it) to the schema host. Users may not realise this is happening.
- **Offline.** Obsidian vaults sync across devices that may not have network access; schemas should travel with the vault.
- **Reproducibility.** Validation results shouldn't change because a remote `$ref` was updated upstream or went 404.

The trade-off is friction: users with a standardised schema (Kubernetes, GitHub Actions, OpenAPI, JSON Schema meta-schemas) must copy it into their vault. A remote opt-in (see `.scratch/remote-schemas/`) addresses this for the cases where the user explicitly accepts the privacy/offline trade-offs — gated by setting, with cached responses written into the vault so subsequent loads stay deterministic.

If remote resolution is added, this ADR remains the default stance; the opt-in is a *layered* extension, not a replacement.
