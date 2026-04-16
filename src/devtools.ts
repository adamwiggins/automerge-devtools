if (typeof browser === "undefined") (globalThis as any).browser = chrome;
browser.devtools.panels.create("Automerge", "icons/database.svg", "panel.html");
