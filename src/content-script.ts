// Runs in the isolated content-script world for every page. Injects
// page-inject.js into the page's main world and relays sync frames between
// the page (via window.postMessage) and the background script (via runtime
// port), which in turn relays to the devtools panel.

(() => {
  if (typeof browser === "undefined") (globalThis as any).browser = chrome;
  const MSG_TAG = "amdt";

  // Inject the page-world script as early as possible.
  const s = document.createElement("script");
  s.src = browser.runtime.getURL("dist/page-inject.js");
  s.async = false;
  (document.head || document.documentElement).appendChild(s);
  s.remove();

  let injectReady = false;
  const pendingToPage: any[] = [];

  // Port to the background script. Wrapped in a reconnect loop so that
  // Chrome's service-worker lifecycle (kill after idle) is transparent.
  let port: browser.runtime.Port;
  function connectPort() {
    port = browser.runtime.connect({ name: "amdt-content" });
    port.onMessage.addListener((frame: any) => {
      if (injectReady) {
        window.postMessage({ source: MSG_TAG, dir: "content→page", frame }, "*");
      } else {
        pendingToPage.push(frame);
      }
    });
    port.onDisconnect.addListener(() => connectPort());
  }
  connectPort();

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const d = event.data;
    if (!d || d.source !== MSG_TAG || d.dir !== "page→content") return;
    if (d.kind === "inject-ready") {
      injectReady = true;
      for (const frame of pendingToPage.splice(0)) {
        window.postMessage({ source: MSG_TAG, dir: "content→page", frame }, "*");
      }
      return;
    }
    if (d.frame) port.postMessage(d.frame);
  });
})();
