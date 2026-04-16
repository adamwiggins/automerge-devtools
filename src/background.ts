// Background script. Routes sync frames between the content script in each
// tab and the devtools panel watching that tab. Buffers frames in either
// direction while one side isn't yet connected.

(() => {
  if (typeof browser === "undefined") (globalThis as any).browser = chrome;
  type Frame = any;
  type TabState = {
    contentPort: browser.runtime.Port | null;
    panelPort: browser.runtime.Port | null;
    contentToPanel: Frame[];
    panelToContent: Frame[];
  };

  const tabs = new Map<number, TabState>();

  function getTab(tabId: number): TabState {
    let s = tabs.get(tabId);
    if (!s) {
      s = {
        contentPort: null,
        panelPort: null,
        contentToPanel: [],
        panelToContent: [],
      };
      tabs.set(tabId, s);
    }
    return s;
  }

  function cleanupIfEmpty(tabId: number) {
    const s = tabs.get(tabId);
    if (!s) return;
    if (!s.contentPort && !s.panelPort) tabs.delete(tabId);
  }

  browser.runtime.onConnect.addListener((port) => {
    console.log("[amdt bg] onConnect", port.name, "tab:", port.sender?.tab?.id);
    if (port.name === "amdt-content") {
      const tabId = port.sender?.tab?.id;
      if (typeof tabId !== "number") return;
      const state = getTab(tabId);
      state.contentPort = port;
      // Flush panel→content buffer.
      for (const f of state.panelToContent.splice(0)) port.postMessage(f);

      port.onMessage.addListener((frame: Frame) => {
        const s = tabs.get(tabId);
        if (!s) return;
        if (s.panelPort) s.panelPort.postMessage(frame);
        else s.contentToPanel.push(frame);
      });
      port.onDisconnect.addListener(() => {
        const s = tabs.get(tabId);
        if (!s) return;
        if (s.contentPort === port) s.contentPort = null;
        cleanupIfEmpty(tabId);
      });
    } else if (port.name === "amdt-panel") {
      // The panel sends its tabId as the first message.
      const init = (msg: any) => {
        const tabId = msg?.tabId;
        if (typeof tabId !== "number") return;
        port.onMessage.removeListener(init);
        console.log("[amdt bg] panel init for tab", tabId, "content present:", !!getTab(tabId).contentPort);
        const state = getTab(tabId);
        state.panelPort = port;
        for (const f of state.contentToPanel.splice(0)) port.postMessage(f);

        port.onMessage.addListener((frame: Frame) => {
          const s = tabs.get(tabId);
          if (!s) return;
          if (s.contentPort) s.contentPort.postMessage(frame);
          else s.panelToContent.push(frame);
        });
        port.onDisconnect.addListener(() => {
          const s = tabs.get(tabId);
          if (!s) return;
          if (s.panelPort === port) s.panelPort = null;
          cleanupIfEmpty(tabId);
        });
      };
      port.onMessage.addListener(init);
    }
  });
})();
