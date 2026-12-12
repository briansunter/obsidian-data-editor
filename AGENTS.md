Work in this checkout and verify the change locally.
Gate: `bun run check`. Release: bump package.json, run `npm_package_version=X.Y.Z bun version-bump.mjs`, commit, then push an annotated tag `X.Y.Z` (no "v"); the Release workflow attaches main.js, manifest.json and styles.css.
JSON tree edits must splice the original source through src/adapters/jsonCst.ts, never regenerate the file from a JS object (that reorders integer-like keys and rounds number literals).
