# Automerge Dev Tools

WebExtension (MV3) that adds a DevTools panel for inspecting Automerge
documents stored in the inspected page's IndexedDB. Works on Firefox and
Chrome. Inspired by LiveStore's devtools
(https://docs.livestore.dev/reference/devtools/).

## Layout

- `src/` — TypeScript sources
  - `devtools.ts` — registers the "Automerge" panel. Passes
    `icons/database.svg` as the tab icon. (Historically Firefox rejected
    `null` for this arg; an empty string or path both work.)
  - `panel.ts` — the devtools panel app (home / database / document /
    repo / repo-document). Imports `@automerge/automerge`,
    `@automerge/automerge-repo`, `vanilla-jsoneditor`.
  - `adapter.ts` — panel-side custom `NetworkAdapter` +
    `EventEmitter` shim + wire-format helpers. Used by `panel.ts` to
    join its own `Repo` to the inspected page's `Repo` over the bridge.
  - `page-inject.ts` — runs in the inspected page's **main world**.
    Polls for `window.__AUTOMERGE_DEVTOOLS_REPO__ = { repo }` and
    attaches a `NetworkAdapter` to `repo.networkSubsystem`.
    Deliberately self-contained (duplicates a stripped adapter +
    EventEmitter inline) so Vite emits one chunk with no cross-entry
    dependencies — it's loaded as a classic `<script src>` and can't
    resolve dynamic-import chunks.
  - `content-script.ts` — runs in the isolated content-script world
    on every page. Injects `dist/page-inject.js` via a `<script>` tag
    at `document_start` and relays frames between `window.postMessage`
    and a background runtime port. Must have zero imports so Vite's
    `format: "es"` output is a plain classic script.
  - `background.ts` — background script. Pairs the content-script
    port and the devtools-panel port by `tabId`, buffering frames in
    either direction until both sides are present. Also zero-imports.
- `extension/` — the unpacked WebExtension
  - `manifest.json` is generated at build time from `manifest.firefox.json`
    or `manifest.chrome.json` depending on the `BROWSER` env var.
  - `devtools.html`, `panel.html` are hand-written.
  - `icons/database.svg` — used both as the extension icon (manifest
    `icons` 48/96) and the devtools panel tab icon.
  - `extension/dist/` is Vite's output (gitignored). HTML files load
    `dist/devtools.js` and `dist/panel.js` as `type="module"`.
- `vite.config.ts` — uses `vite-plugin-wasm` + `vite-plugin-top-level-await`
  so Automerge's WASM loads correctly. Multi-entry rollup config, no HTML
  entry points (the HTML is hand-written).

## Build / dev

- `npm run build` — one-shot Firefox build into `extension/dist/`.
- `npm run build:chrome` — one-shot Chrome build.
- `npm run dev` — `vite build --watch` (Firefox); after each rebuild,
  click "Reload" on the temporary add-on in `about:debugging`.
- `npm run dev:chrome` — same, but targeting Chrome.

Each build copies the appropriate manifest (`manifest.firefox.json` or
`manifest.chrome.json`) → `extension/manifest.json`.

## Loading in Firefox

`about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** →
pick `extension/manifest.json`.

## Loading in Chrome

`chrome://extensions` → enable **Developer mode** → **Load unpacked** →
pick the `extension/` directory (after `npm run build:chrome`).

## Gotchas

- Devtools panels only register when DevTools is (re)opened *after* the
  add-on is loaded. Close DevTools fully and reopen. (Both browsers.)
- Panels don't attach to `about:`, `moz-extension:`, `chrome://`, or
  New Tab — test on a regular `http(s)://` page.
- Errors from `devtools.js` surface in the extension's own inspector,
  not the page's DevTools console. Errors from `panel.js` surface in
  the panel's own inspector. On Firefox use about:debugging → Inspect
  on the extension; on Chrome use `chrome://extensions` → Inspect
  views → the devtools page, or right-click the panel and Inspect.
- The panel page is subject to the extension CSP
  (`script-src 'self' 'wasm-unsafe-eval'`). No inline event handlers in
  `panel.html` — not even `onerror="this.remove()"` on a `<link>`. Wire
  everything from `panel.ts`.
- **Firefox MV3 host permissions are opt-in.** With
  `host_permissions: ["<all_urls>"]` in the manifest, static
  `content_scripts` whose matches overlap with an *ungranted* host
  permission do not auto-inject. Symptom: the background script is
  alive, the panel connects, but `[amdt bg] panel init … content
  present: false` and no `[amdt page]` logs appear. Fix: go to
  `about:addons` → Automerge Dev Tools → Permissions → enable
  "Access your data for all websites" once. Long-term fix would be to
  drop the always-on permission and inject on demand under `activeTab`.
- **Chrome service-worker lifecycle.** Chrome's MV3 background is a
  service worker that can be terminated after ~30 s of idle. When this
  happens, all `runtime.Port` connections are dropped. Both the
  content script and the panel auto-reconnect on `port.onDisconnect`;
  the Automerge sync protocol resumes from where it left off (or
  re-syncs from scratch if sync-state was lost — a few extra round
  trips at most).
- CSP warnings about `Missing 'unsafe-eval'` pointing at a `new
  Function('')` inside `panel.js` are noise — that's a cbor-x (pulled
  in by `automerge-repo`) capability probe wrapped in try/catch; it
  expects to fail under strict CSP and falls back to a slower object
  reader (`inlineObjectReadThreshold = Infinity`).
- Build-time Rollup warnings about `splice`/`updateText`/`getCursor*`
  "not exported by @automerge/automerge/slim" are harmless as long as
  we don't exercise Text-ref code paths. `automerge-repo` imports the
  `slim` build; the full `@automerge/automerge` we also pull in
  self-initializes the wasm and Vite de-dupes the underlying module.

## UI: five views

`src/panel.ts` keeps a single `state: View` in memory and re-renders on
navigation. `navigate()` runs a `viewCleanup` hook so per-view
subscriptions (live `DocHandle` listeners) are torn down on exit.

The home screen has **two sections**, stacked:
- **Currently open** — the inspected page's live Repo, detected by
  probing for `window.__AUTOMERGE_DEVTOOLS_REPO__`. If no shim is
  present, this section shows help text with the one-liner the app
  needs to add (`window.__AUTOMERGE_DEVTOOLS_REPO__ = { repo }`).
- **Stored in IndexedDB** — the existing heuristic-matched database
  cards.

Views:
- **Home** — two-section layout described above.
- **Database** — list of documents in an IDB-matched DB, sorted by
  size descending. Static snapshot, read through `inspectedWindow.eval`.
- **Document** (IDB path) — reconstructs the doc from snapshot +
  incremental chunks via `Automerge.load`/`loadIncremental` and renders
  read-only in `vanilla-jsoneditor` (`Mode.tree`). Header shows
  `SIZE · N changes`.
- **Repo** — list of documents in the live page Repo. Currently still
  enumerated via `inspectedWindow.eval` of `Object.keys(repo.handles)`;
  could be upgraded later to use the sync bridge and show a "live"
  marker for docs with pending changes.
- **Repo document** — lazy-initializes the panel-side `Repo` (see
  "Sync bridge" below), calls `repo.find(stringifyAutomergeUrl({
  documentId }))`, and subscribes to the returned `DocHandle`'s
  `change` event to re-render. Header shows `N changes · live`. Edits
  made in the panel (not yet exposed in UI) would sync back to the
  page's Repo as a new actor.

Breadcrumb header: `Automerge Dev Tools` → (database icon + db/repo name).
The doc ID is intentionally *not* in the breadcrumb — it would duplicate
the section head below it. Both crumbs navigate back when clicked.

Automerge docs contain proxies and may hold `Uint8Array` values, which
`JSONEditor` can't render directly. `toPlainJson` does a `JSON.parse(JSON.
stringify(...))` round trip with a replacer that stringifies `Uint8Array`
to `<Uint8Array Nb>`.

Write support in the IDB path is deliberately out of scope: the page's
live `Repo` wouldn't see writes made directly to IDB, and concurrent
writes would race. The sync-bridge path (Repo view) doesn't have this
problem — edits can go through the panel's own `Repo` and flow back as
a new actor — but no edit UI is wired yet.

## Sync bridge (panel ↔ page Repo)

The "Currently open" and Repo views use a live sync bridge so the
panel can `repo.find(id)` the same documents the page has open and
receive reactive updates. Architecture:

```
page Repo ──postMessage── content script ──runtime port── background ──runtime port── panel Repo
```

Four hops, one `browser.runtime.Port` on each end of the background.

**Shim.** The app opts in by setting
`window.__AUTOMERGE_DEVTOOLS_REPO__ = { repo }`. Optional `name` field
overrides the default "Repo for \<host>" label shown on the card.

**NetworkAdapter**. Both sides use a custom `DevtoolsNetworkAdapter`
(one copy in `src/adapter.ts` for the panel, another inlined into
`src/page-inject.ts` to keep it a single chunk). The adapter is
**duck-typed** — `NetworkSubsystem.addNetworkAdapter` only calls
`.on/.connect/.send/.isReady/.whenReady`, no `instanceof` checks —
so bundling our own tiny class alongside the user's copy of
`automerge-repo` is fine even though they're different class
identities.

**Wire protocol.** Small frame envelope; see `WireFrame` in
`src/adapter.ts`. Three kinds: `hello` / `hello-ack` (peer
announcements that carry a `peerId`), `bye`, and `msg` (a wrapped
`RepoMessage`). Because runtime ports re-serialize, the `data:
Uint8Array` field on sync messages is **base64-encoded** on the wire
and decoded by the receiving adapter (`toWire` / `fromWire`).

**Handshake.** Each side sends `hello` on `adapter.connect()`. On
receiving a `hello` the other side emits `peer-candidate` to its
`NetworkSubsystem` and replies with a `hello-ack` so an early hello
(arriving before the receiver had connected) still gets acknowledged.
The background buffers frames in both directions until its per-tab
pair (content-script port + panel port) is complete.

**Lazy construction.** The panel-side `Repo` is not created on home
load — `getPanelRepo()` runs on first navigation into a repo-document
view. That's when the panel port connects to the background and the
handshake runs. Until that point the page-side adapter sits idle
(still attached to the user's Repo, but no peer known, so
`NetworkSubsystem.send` drops messages to it — zero overhead).

**Bootstrap order matters.** `content-script.ts` injects
`page-inject.js` at `document_start`, but between injection and
`page-inject`'s script-element execution the content script can't
reach it. The content script therefore holds every inbound frame
until the page posts an `inject-ready` event (first thing
`page-inject` does after installing its `window.message` listener).
Symmetrically, `page-inject` buffers inbound frames until it's found
the shim and added the adapter to the Repo.

**Tracing.** Every hop logs with an `[amdt …]` prefix:
- `[amdt page]` — in the inspected page's own DevTools console
  (page-inject runs in the main world).
- `[amdt bg]` — in the extension background inspector at
  `about:debugging` → Automerge Dev Tools → **Inspect**.
- `[amdt panel]` — in the panel's own inspector (detach the DevTools
  window and open DevTools on that).

A happy-path click into a doc should show, in order: panel
`adapter.connect` → `bg panel init … content present: true` →
panel `adapter.recv hello` → panel `adapter.send request` → a
stream of `adapter.recv msg sync` / `adapter.send sync`. If `content
present` is `false` see the host-permission gotcha above.

## IndexedDB bridge (eval-based)

`browser.devtools.inspectedWindow.eval` runs a string in the inspected
page. It does **not** await Promises — returning one fails to serialize.
So `src/panel.ts` has an `inspectedAsync` helper that:
1. Kicks off an async IIFE in the page that stores its result on
   `window[token]`.
2. Polls that slot with small sync `eval` calls until `{ done: true }`.
3. Deletes the slot and returns `result` (or throws `error`).

**Cross-browser caveat:** Firefox's `browser.devtools.inspectedWindow.eval`
is Promise-based (resolves to `[result, exceptionInfo]`). Chrome's is
callback-based — the Promise form resolves to `undefined`. `inspectedEval`
handles both by passing a callback (third arg; Chrome uses it, Firefox
ignores it) and chaining on the Promise return (Firefox uses it, Chrome
returns void). A `settled` guard prevents double-resolution.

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

- Drop the always-on `<all_urls>` host permission and inject the
  content script on-demand via `browser.scripting.executeScript` when
  the user opens the panel (under `activeTab`).
- Remove the `[amdt …]` tracing, or gate it behind a debug flag.
- Upgrade the Repo view listing to use the sync bridge instead of the
  eval enumeration, so it can mark "live" / show pending-change
  counts without polling.
- Wire an edit UI — `vanilla-jsoneditor` supports editable modes;
  edits made in the panel would sync back to the page's Repo as a
  separate actor (no race with IDB).
- Live updates for the IDB-only views: poll or hook IndexedDB writes
  so "Stored in IndexedDB" stats refresh without a manual reload.
## Cross-browser compat

Source code uses Firefox's `browser.*` APIs throughout. A one-line shim
at the top of each entry point (`if (typeof browser === "undefined")
(globalThis as any).browser = chrome;`) polyfills it from Chrome's
`chrome.*` namespace. Types come from `@types/firefox-webext-browser`;
`src/env.d.ts` declares `chrome` with the same shape.

The manifests differ only in the `background` key (Firefox:
`{ scripts: [...] }`, Chrome: `{ service_worker: ..., type: "module" }`)
and Firefox's `browser_specific_settings`. The build copies the right
template (`manifest.firefox.json` or `manifest.chrome.json`) into
`extension/manifest.json` based on the `BROWSER` env var.

Chrome's service worker can be killed when idle. Both the content
script and the panel reconnect their `runtime.Port` on `onDisconnect`.
The Automerge sync protocol is designed for intermittent connectivity,
so reconnection is seamless — at most a few extra sync round-trips.
