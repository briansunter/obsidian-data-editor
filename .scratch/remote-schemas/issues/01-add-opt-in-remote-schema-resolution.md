# Add opt-in remote JSON Schema resolution

Status: ready-for-human

Today all schemas come from `loadVaultFile` (see ADR 0005). Add an opt-in path so users can resolve schemas (and `$ref`s) over HTTPS when they want — without changing the default.

## Why human-first

UX call about how the opt-in is presented, how cached schemas are stored, and how `$ref` chains across local + remote are surfaced. Worth a short design discussion before implementation.

## Proposed shape

- New setting **Allow remote schema resolution** (default off). When off, current behaviour: no network calls, schema strings starting with `http(s)://` are treated as errors with a clear diagnostic ("Remote schemas are disabled — enable in settings or copy the schema into your vault").
- When on:
  - Schema mapping accepts `https://...` on the right-hand side (`*.yaml => https://json.schemastore.org/...`).
  - Resolved schemas are written to a per-vault cache directory (e.g. `.obsidian/plugins/data-editor/cache/<sha256>.json`) so subsequent loads are offline-safe and reproducible.
  - A **Refresh remote schemas** command bypasses the cache for a one-shot re-fetch.
  - `$ref` resolution inside a remote schema follows the same allow/cache rule; `$ref` from a local schema to a remote URL is denied unless the setting is on.

## Acceptance

- With the setting off, `https://...` in a mapping or `$ref` produces a diagnostic, not a fetch.
- With the setting on, a remote schema is fetched once, cached, and subsequent loads work offline.
- The cache lives inside the vault (so it travels with sync) and is gitignorable.
- The Refresh command re-fetches all currently mapped remote schemas.

## Out of scope

- Auto-discovering schemas via `$schema` keyword in the data file (would also need this opt-in but is a separate ticket).
- A schema-store browser UI inside settings.
