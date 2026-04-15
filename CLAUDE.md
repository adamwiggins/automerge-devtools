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
  - `devtools.ts` — registers the "Automerge" panel. Passes
    `icons/database.svg` as the tab icon. (Historically Firefox rejected
    `null` for this arg; an empty string or path both work.)
  - `panel.ts` — single-file three-view app (home / database / document).
    Imports `@automerge/automerge` and `vanilla-jsoneditor`.
- `extension/` — the unpacked WebExtension
  - `manifest.json`, `devtools.html`, `panel.html` are hand-written.
  - `icons/database.svg` — used both as the extension icon (manifest
    `icons` 48/96) and the devtools panel tab icon.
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
- The panel page is subject to the extension CSP
  (`script-src 'self' 'wasm-unsafe-eval'`). No inline event handlers in
  `panel.html` — not even `onerror="this.remove()"` on a `<link>`. Wire
  everything from `panel.ts`.

## UI: three views

`src/panel.ts` keeps a single `state: View` in memory and re-renders on
navigation. Views:

- **Home** — card grid of databases that pass the automerge heuristic.
  Each card shows `N documents · SIZE`.
- **Database** — list of documents in the selected DB, sorted by size
  descending (we have no timestamp data, so size is the best available
  ordering). Each row: docId (monospace), size.
- **Document** — full doc reconstructed and rendered read-only in
  `vanilla-jsoneditor` (`Mode.tree`). Header shows `SIZE · N changes`.

Breadcrumb header: `Automerge Dev Tools` → (database icon + db name).
The doc ID is intentionally *not* in the breadcrumb — it would duplicate
the section head below it. Both crumbs navigate back when clicked.

Automerge docs contain proxies and may hold `Uint8Array` values, which
`JSONEditor` can't render directly. `toPlainJson` does a `JSON.parse(JSON.
stringify(...))` round trip with a replacer that stringifies `Uint8Array`
to `<Uint8Array Nb>`.

Write support is deliberately out of scope for now: the page's live
`Repo` wouldn't see writes made directly to IDB, and concurrent writes
would race. Revisit once there's a page-side hook.

## Page ↔ panel bridge

`browser.devtools.inspectedWindow.eval` runs a string in the inspected
page. It does **not** await Promises — returning one fails to serialize.
So `src/panel.ts` has an `inspectedAsync` helper that:
1. Kicks off an async IIFE in the page that stores its result on
   `window[token]`.
2. Polls that slot with small sync `eval` calls until `{ done: true }`.
3. Deletes the slot and returns `result` (or throws `error`).

Results must be JSON-serializable. **`Uint8Array` does not cross the
bridge** — it comes back as `{}`. For doc reconstruction, `loadDocChunks`
base64-encodes each chunk's `value.binary` in the page (via
`String.fromCharCode` + `btoa`) and decodes on the panel side before
handing the bytes to `Automerge.load` / `Automerge.loadIncremental`.

For cheap summaries (home / database views), we avoid shipping bytes at
all: the page-side cursor scans read `value.binary.byteLength` directly
and return only numbers + strings.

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

`enumerateDbs` picks the first store per DB that matches (`hasAdapterId
|| chunkLike > 0`) and drops non-matching DBs from the home view.

Sources (verified against automerge-repo `main` at time of writing):
- `packages/automerge-repo-storage-indexeddb/src/index.ts` — adapter defaults
- `packages/automerge-repo/src/storage/StorageSubsystem.ts` — key shapes

## Chunks vs. ops (what "size" really measures)

automerge-repo stores two content chunk kinds per doc: `snapshot` (full
compacted save) and `incremental` (one `saveIncremental()` batch, which
can carry many ops). `sync-state` is sync bookkeeping, not content.

`StorageSubsystem` periodically compacts: when enough incrementals pile
up it writes a new snapshot and deletes the old chunks. So chunk count
is really "writes since last compaction" + "snapshots that exist" —
*not* a measure of document complexity. A doc with 25k ops that just
compacted shows as 1 chunk.

That's why size (sum of `binary.byteLength` across snapshot +
incremental chunks) is what we display in the list views — it reflects
actual storage cost and scales with history, and it's computable without
loading anything. Ops count is only shown on the document view (where we
load the doc anyway) via `Automerge.getAllChanges(doc).length`.

## Likely next steps

- Live updates: poll or hook IndexedDB writes to refresh the panel.
- Chrome port: `browser` → `chrome`, adapt manifest, verify WASM loads
  under MV3 constraints (the panel is a regular extension page, so it
  should — the service-worker restriction wouldn't apply here).
- Optional write support, once we have a story for keeping the page's
  live Repo in sync with panel-side edits.
