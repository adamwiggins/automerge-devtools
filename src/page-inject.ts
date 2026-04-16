// Runs in the inspected page's main world. Installed by content-script via a
// <script> tag pointing at a web_accessible_resource.
//
// Waits for `window.__AUTOMERGE_DEVTOOLS_REPO__ = { repo }` to appear, then
// attaches a custom NetworkAdapter to the user's Repo and relays sync traffic
// to the content script via window.postMessage. The content script in turn
// relays through the background script to the devtools panel, which hosts its
// own Repo on the other end.
//
// This file is deliberately self-contained (no imports from ./adapter) so
// Vite emits one chunk with no cross-entry dependencies.

(() => {
  const SHIM_KEY = "__AUTOMERGE_DEVTOOLS_REPO__";
  const MSG_TAG = "amdt";

  type WireFrame =
    | { kind: "hello"; peerId: string; peerMetadata?: any }
    | { kind: "hello-ack"; peerId: string; peerMetadata?: any }
    | { kind: "bye"; peerId: string }
    | { kind: "msg"; msg: any };

  function bytesToBase64(u8: Uint8Array): string {
    let s = "";
    for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
    return btoa(s);
  }
  function base64ToBytes(b64: string): Uint8Array {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function toWire(msg: any) {
    const out: any = { ...msg };
    if (msg.data instanceof Uint8Array) out.data = bytesToBase64(msg.data);
    return out;
  }
  function fromWire(msg: any) {
    const out: any = { ...msg };
    if (typeof msg.data === "string") out.data = base64ToBytes(msg.data);
    return out;
  }

  class EventEmitter {
    private readonly ls = new Map<string, Set<(...a: any[]) => void>>();
    on(e: string, fn: (...a: any[]) => void) {
      let s = this.ls.get(e);
      if (!s) this.ls.set(e, (s = new Set()));
      s.add(fn);
      return this;
    }
    off(e: string, fn: (...a: any[]) => void) {
      this.ls.get(e)?.delete(fn);
      return this;
    }
    removeListener(e: string, fn: (...a: any[]) => void) {
      return this.off(e, fn);
    }
    removeAllListeners(e?: string) {
      if (e) this.ls.delete(e);
      else this.ls.clear();
      return this;
    }
    emit(e: string, ...args: any[]) {
      const s = this.ls.get(e);
      if (!s) return false;
      for (const fn of Array.from(s)) fn(...args);
      return true;
    }
  }

  class DevtoolsNetworkAdapter extends EventEmitter {
    peerId: string | undefined;
    peerMetadata: any;
    private ready = false;
    private readyPromise: Promise<void>;
    private resolveReady!: () => void;
    private remotePeerId: string | null = null;

    constructor() {
      super();
      this.readyPromise = new Promise((r) => (this.resolveReady = r));
    }
    isReady() {
      return this.ready;
    }
    whenReady() {
      return this.readyPromise;
    }
    private markReady() {
      if (!this.ready) {
        this.ready = true;
        this.resolveReady();
        this.emit("ready", { network: this });
      }
    }
    connect(peerId: string, peerMetadata?: any) {
      console.log("[amdt page] adapter.connect", peerId);
      this.peerId = peerId;
      this.peerMetadata = peerMetadata;
      sendFrame({ kind: "hello", peerId, peerMetadata });
    }
    send(message: any) {
      console.log("[amdt page] adapter.send", message.type, message.documentId);
      sendFrame({ kind: "msg", msg: toWire(message) });
    }
    disconnect() {
      if (this.remotePeerId) {
        this.emit("peer-disconnected", { peerId: this.remotePeerId });
        this.remotePeerId = null;
      }
      if (this.peerId) sendFrame({ kind: "bye", peerId: this.peerId });
      this.emit("close");
    }
    handleFrame(frame: WireFrame) {
      console.log(
        "[amdt page] adapter.recv",
        frame.kind,
        frame.kind === "msg" ? frame.msg.type : "",
      );
      if (frame.kind === "hello") {
        if (!this.remotePeerId) {
          this.remotePeerId = frame.peerId;
          this.emit("peer-candidate", {
            peerId: frame.peerId,
            peerMetadata: frame.peerMetadata || {},
          });
          this.markReady();
        }
        if (this.peerId) {
          sendFrame({
            kind: "hello-ack",
            peerId: this.peerId,
            peerMetadata: this.peerMetadata,
          });
        }
      } else if (frame.kind === "hello-ack") {
        if (!this.remotePeerId) {
          this.remotePeerId = frame.peerId;
          this.emit("peer-candidate", {
            peerId: frame.peerId,
            peerMetadata: frame.peerMetadata || {},
          });
          this.markReady();
        }
      } else if (frame.kind === "bye") {
        if (this.remotePeerId === frame.peerId) {
          this.emit("peer-disconnected", { peerId: frame.peerId });
          this.remotePeerId = null;
        }
      } else if (frame.kind === "msg") {
        this.emit("message", fromWire(frame.msg));
      }
    }
  }

  let adapter: DevtoolsNetworkAdapter | null = null;
  const pendingInbound: WireFrame[] = [];

  function sendFrame(frame: WireFrame) {
    window.postMessage({ source: MSG_TAG, dir: "page→content", frame }, "*");
  }

  window.addEventListener("message", (event) => {
    if (event.source !== window) return;
    const d = event.data;
    if (!d || d.source !== MSG_TAG || d.dir !== "content→page") return;
    const frame: WireFrame = d.frame;
    if (adapter) adapter.handleFrame(frame);
    else pendingInbound.push(frame);
  });

  // Announce we're ready to receive.
  window.postMessage({ source: MSG_TAG, dir: "page→content", kind: "inject-ready" }, "*");

  function tryInstall() {
    if (adapter) return true;
    const shim = (window as any)[SHIM_KEY];
    if (!shim || !shim.repo) return false;
    const repo = shim.repo;
    const net = repo?.networkSubsystem;
    if (!net || typeof net.addNetworkAdapter !== "function") {
      console.warn("[automerge-devtools] shim.repo.networkSubsystem missing addNetworkAdapter");
      return false;
    }
    adapter = new DevtoolsNetworkAdapter();
    try {
      net.addNetworkAdapter(adapter);
      console.log("[amdt page] adapter installed on repo", repo.peerId);
    } catch (e) {
      console.error("[amdt page] addNetworkAdapter failed", e);
      adapter = null;
      return false;
    }
    // Flush any panel→page frames that arrived before install completed.
    for (const frame of pendingInbound.splice(0)) adapter.handleFrame(frame);
    return true;
  }

  if (!tryInstall()) {
    const iv = setInterval(() => {
      if (tryInstall()) clearInterval(iv);
    }, 500);
  }
})();
