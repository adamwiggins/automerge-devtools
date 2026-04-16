// Cross-browser compat: Firefox exposes extension APIs as `browser.*`,
// Chrome as `chrome.*`. Both are Promise-based in MV3. We keep the code
// using `browser.*` and polyfill it from `chrome` when missing.
declare var chrome: typeof browser;
