# Automerge Dev Tools

This is a browser plugin that lets you inspect the contents of Automerge
documents, either live on the current page or stored in your browser's
IndexedDb.

## Loading in Firefox (temporary install)

1. `npm run build`
2. Open `about:debugging#/runtime/this-firefox`
3. Click **Load Temporary Add-on…**
4. Select `extension/manifest.json`
5. Open `about:addons`, select Automerge Dev Tools ... and turn permissions on
5. Open any page, open DevTools, switch to the **Automerge** tab

## Loading in Chrome (temporary install)

1. `npm run build:chrome`
2. Open `chrome://extensions`
3. Enable **Developer mode** (toggle in the top-right)
4. Click **Load unpacked**
5. Select the `extension/` directory
6. Open any page, open DevTools, switch to the **Automerge** tab

## Live sync

Follow the instructions in the dev tools UI to set the `window` shim to your
local Automerge Repo.

