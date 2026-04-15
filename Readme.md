# Automerge Dev Tools

This is a browser plugin that lets you inspect the contents of Automerge
documents stored in your browser's IndexedDb.

## Loading in Firefox (temporary install)

1. Open `about:debugging#/runtime/this-firefox`
2. Click **Load Temporary Add-on…**
3. Select `extension/manifest.json`
4. Open any page, open DevTools, switch to the **Automerge** tab

## Live sync

Follow the instructions in the dev tools UI to set the `window` shim to your
local Automerge Repo.

You'll also need to go to about:addons, select Automerge Dev Tools ... and turn
all permissions on.

