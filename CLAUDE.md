# Automerge Dev Tools

Firefox WebExtension that adds a DevTools panel for inspecting Automerge
documents stored in the inspected page's IndexedDB. Inspired by LiveStore's
devtools (https://docs.livestore.dev/reference/devtools/).

## Target

Firefox first (MV3). Chrome later — the `browser.devtools.*` APIs are
portable, but Chrome's MV3 service-worker constraints around WASM are why
we're not starting there. The panel itself is a normal extension page, so
WASM loading from `moz-extension://` works fine.

## Layout

- `src/` — TypeScript sources
  - `devtools.ts` — registers the "Automerge" panel. Firefox rejects `null`
    for the icon arg; pass `""`.
  - `panel.ts` — imports `@automerge/automerge`, enumerates IndexedDB in
    the inspected page, renders findings.
- `extension/` — the unpacked WebExtension
  - `manifest.json`, `devtools.html`, `panel.html` are hand-written.
  - `extension/dist/` is Vite's output (gitignored). HTML files load
    `dist/devtools.js` and `dist/panel.js` as `type="module"`.
- `vite.config.ts` — uses `vite-plugin-wasm` + `vite-plugin-top-level-await`
  so Automerge's WASM loads correctly. Multi-entry rollup config, no HTML
  entry points (the HTML is hand-written).

## Build / dev

- `npm run build` — one-shot build into `extension/dist/`.
- `npm run dev` — `vite build --watch`; after each rebuild, click "Reload"
  on the temporary add-on in `about:debugging`.

## Loading in Firefox

`about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** →
pick `extension/manifest.json`.

Gotchas:
- Devtools panels only register when DevTools is (re)opened *after* the
  add-on is loaded. Close DevTools fully and reopen.
- Panels don't attach to `about:`, `moz-extension:`, or New Tab — test on a
  regular `http(s)://` page.
- Errors from `devtools.js` surface in the extension's own inspector
  (about:debugging → Inspect), not the page's DevTools console. Errors
  from `panel.js` surface in the panel's own inspector — right-click
  inside the Automerge tab → Inspect Accessibility Properties is NOT it;
  use about:debugging → Inspect on the extension and switch context, or
  detach the devtools window and inspect that.

## Page ↔ panel bridge

`browser.devtools.inspectedWindow.eval` runs a string in the inspected
page. It does **not** await Promises — returning one fails to serialize.
So `src/panel.ts` has an `inspectedAsync` helper that:
1. Kicks off an async IIFE in the page that stores its result on
   `window[token]`.
2. Polls that slot with small sync `eval` calls until `{ done: true }`.
3. Deletes the slot and returns `result` (or throws `error`).

All complex data must be JSON-serializable — IDB keys that are Uint8Array
are stringified to `"<binary>"` by the helper before returning.

## Automerge-repo detection

The default database/store names are `"automerge"` / `"documents"`, but
both are user-overridable via
`new IndexedDBStorageAdapter(dbName, storeName)`, so matching by name
alone would miss custom configs. Detect by **content fingerprint**
instead:

1. Every adapter instance writes a singleton entry with key
   `["storage-adapter-id"]` — presence of this key is a strong signal.
2. Document chunks are keyed
   `[documentId, "snapshot" | "incremental" | "sync-state", hash]` —
   any such key in a store is also a strong signal.
3. Storage values are `{ key: string[], binary: Uint8Array }`.

`looksLikeAutomergeRepo` (in `src/panel.ts`) flags any DB containing a
store with either signal. Matching DBs render at the top with the
`automerge-repo` badge; non-matching DBs are collapsed under an "Other
IndexedDB databases" `<details>`.

Sources (verified against automerge-repo `main` at time of writing):
- `packages/automerge-repo-storage-indexeddb/src/index.ts` — adapter defaults
- `packages/automerge-repo/src/storage/StorageSubsystem.ts` — key shapes

## Likely next steps

- Reconstruct documents: read all `snapshot` + `incremental` chunks for a
  given docId, concatenate, `Automerge.load()`, render the materialized
  value tree.
- Live updates: poll or hook IndexedDB writes to refresh the panel.
- Chrome port: `browser` → `chrome`, adapt manifest, verify WASM loads
  under MV3 constraints (the panel is a regular extension page, so it
  should — the service-worker restriction wouldn't apply here).
