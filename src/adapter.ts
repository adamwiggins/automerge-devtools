// Minimal EventEmitter with the bits automerge-repo's NetworkSubsystem calls
// on NetworkAdapters (.on / .off / .emit / .removeAllListeners).
class EventEmitter {
  private readonly listeners = new Map<string, Set<(...args: any[]) => void>>();
  on(event: string, fn: (...args: any[]) => void) {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn);
    return this;
  }
  off(event: string, fn: (...args: any[]) => void) {
    this.listeners.get(event)?.delete(fn);
    return this;
  }
  removeListener(event: string, fn: (...args: any[]) => void) {
    return this.off(event, fn);
  }
  removeAllListeners(event?: string) {
    if (event) this.listeners.delete(event);
    else this.listeners.clear();
    return this;
  }
  emit(event: string, ...args: any[]) {
    const set = this.listeners.get(event);
    if (!set) return false;
    for (const fn of Array.from(set)) fn(...args);
    return true;
  }
}

export type WireFrame =
  | { kind: "hello"; peerId: string; peerMetadata?: any }
  | { kind: "hello-ack"; peerId: string; peerMetadata?: any }
  | { kind: "bye"; peerId: string }
  | { kind: "msg"; msg: WireMessage };

// RepoMessage with `data: Uint8Array` serialized as base64 for transport.
export type WireMessage = {
  type: string;
  senderId: string;
  targetId: string;
  documentId?: string;
  data?: string; // base64
  count?: number;
  sessionId?: string;
  [k: string]: any;
};

export interface Transport {
  send(frame: WireFrame): void;
  onMessage(handler: (frame: WireFrame) => void): () => void;
}

const BYTE_FIELDS = ["data"] as const;

export function toWire(msg: any): WireMessage {
  const out: WireMessage = { ...msg };
  for (const f of BYTE_FIELDS) {
    const v = msg[f];
    if (v instanceof Uint8Array) out[f] = bytesToBase64(v);
  }
  return out;
}

export function fromWire(msg: WireMessage): any {
  const out: any = { ...msg };
  for (const f of BYTE_FIELDS) {
    const v = msg[f];
    if (typeof v === "string") out[f] = base64ToBytes(v);
  }
  return out;
}

export function bytesToBase64(u8: Uint8Array): string {
  let s = "";
  for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
  return btoa(s);
}

export function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export class DevtoolsNetworkAdapter extends EventEmitter {
  peerId: string | undefined;
  peerMetadata: any;
  private transport: Transport;
  private ready = false;
  private readonly readyPromise: Promise<void>;
  private resolveReady!: () => void;
  private remotePeerId: string | null = null;
  private unsubscribe: (() => void) | null = null;

  constructor(transport: Transport) {
    super();
    this.transport = transport;
    this.readyPromise = new Promise((r) => {
      this.resolveReady = r;
    });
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
    console.log("[amdt panel] adapter.connect", peerId);
    this.peerId = peerId;
    this.peerMetadata = peerMetadata;
    this.unsubscribe = this.transport.onMessage((frame) =>
      this.handleFrame(frame),
    );
    this.transport.send({ kind: "hello", peerId, peerMetadata });
  }

  send(message: any) {
    console.log("[amdt panel] adapter.send", message.type, message.documentId);
    this.transport.send({ kind: "msg", msg: toWire(message) });
  }

  disconnect() {
    if (this.remotePeerId) {
      this.emit("peer-disconnected", { peerId: this.remotePeerId });
      this.remotePeerId = null;
    }
    this.unsubscribe?.();
    this.unsubscribe = null;
    if (this.peerId) {
      this.transport.send({ kind: "bye", peerId: this.peerId });
    }
    this.emit("close");
  }

  private handleFrame(frame: WireFrame) {
    console.log(
      "[amdt panel] adapter.recv",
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
      // Echo so the initiator also learns our peerId, even if their hello
      // reached us before we called connect().
      if (this.peerId) {
        this.transport.send({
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
