# Automerge Dev Tools

Browser extension that adds a DevTools panel for inspecting Automerge
documents stored in the inspected page's IndexedDB. Inspired by LiveStore's
devtools (https://docs.livestore.dev/reference/devtools/).

## Target

Firefox first (MV3 WebExtension). Chrome compatibility comes later — the
`browser.devtools.*` APIs are portable, but Chrome's MV3 service-worker
constraints around WASM are the reason we're not starting there.

## Layout

All extension source lives in `extension/` as plain static files (no build
step yet):

- `manifest.json` — MV3, declares `devtools_page`, Gecko id set
- `devtools.html` / `devtools.js` — registers the "Automerge" panel via
  `browser.devtools.panels.create`. Note: Firefox rejects `null` for the
  icon argument; pass `""`.
- `panel.html` / `panel.js` — the panel UI itself

## Loading in Firefox

`about:debugging#/runtime/this-firefox` → **Load Temporary Add-on…** →
pick `extension/manifest.json`.

Gotchas:
- Devtools panels only register when DevTools is (re)opened *after* the
  add-on is loaded. Close DevTools fully and reopen.
- Panels don't attach to `about:`, `moz-extension:`, or New Tab — test on a
  regular `http(s)://` page.
- Errors from `devtools.js` surface in the extension's own inspector
  (about:debugging → Inspect), not the page's DevTools console.

## Likely next steps

- Add a bundler (vite/esbuild) so we can ship `@automerge/automerge` + WASM
- Read IndexedDB from the inspected page via
  `browser.devtools.inspectedWindow.eval` or a content script bridge
- Render document contents / history in the panel
