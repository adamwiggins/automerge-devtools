if (typeof browser === "undefined") (globalThis as any).browser = chrome;
import * as Automerge from "@automerge/automerge";
import { Repo, stringifyAutomergeUrl } from "@automerge/automerge-repo";
import type { DocumentId, DocHandle } from "@automerge/automerge-repo";
import { createJSONEditor, Mode, type Content, type OnChangeStatus } from "vanilla-jsoneditor";
import { DevtoolsNetworkAdapter, type Transport, type WireFrame } from "./adapter";

type DbCard = {
  name: string;
  version: number | null;
  storeName: string;
  docCount: number;
  sizeBytes: number;
};

type DocRow = {
  docId: string;
  sizeBytes: number;
  chunkCount: number;
};

type RepoInfo = {
  name: string;
  docCount: number;
};

type View =
  | { kind: "home" }
  | { kind: "database"; db: DbCard }
  | { kind: "document"; db: DbCard; docId: string }
  | { kind: "repo"; repo: RepoInfo }
  | { kind: "repo-document"; repo: RepoInfo; docId: string };

const appEl = document.getElementById("app")!;
let state: View = { kind: "home" };
let editor: ReturnType<typeof createJSONEditor> | null = null;
let viewCleanup: (() => void) | null = null;

function navigate(next: View) {
  if (viewCleanup) {
    try {
      viewCleanup();
    } catch {}
    viewCleanup = null;
  }
  if (editor) {
    editor.destroy();
    editor = null;
  }
  state = next;
  void render();
}

let panelRepo: Repo | null = null;
function getPanelRepo(): Repo {
  if (panelRepo) return panelRepo;
  const handlers = new Set<(f: WireFrame) => void>();
  // Mutable port — replaced on reconnect when Chrome's service worker
  // is killed and the port drops.
  let port: browser.runtime.Port;
  function connectPort() {
    port = browser.runtime.connect({ name: "amdt-panel" });
    port.postMessage({ tabId: browser.devtools.inspectedWindow.tabId });
    port.onMessage.addListener((frame: unknown) => {
      for (const h of Array.from(handlers)) h(frame as WireFrame);
    });
    port.onDisconnect.addListener(() => connectPort());
  }
  connectPort();
  const transport: Transport = {
    send(frame) {
      port.postMessage(frame);
    },
    onMessage(h) {
      handlers.add(h);
      return () => {
        handlers.delete(h);
      };
    },
  };
  const adapter = new DevtoolsNetworkAdapter(transport);
  panelRepo = new Repo({ network: [adapter as any] });
  return panelRepo;
}

async function render() {
  appEl.innerHTML = "";
  appEl.appendChild(renderHeader());
  const body = document.createElement("div");
  body.className = "body";
  appEl.appendChild(body);

  try {
    if (state.kind === "home") await renderHome(body);
    else if (state.kind === "database") await renderDatabase(body, state.db);
    else if (state.kind === "document") await renderDocument(body, state.db, state.docId);
    else if (state.kind === "repo") await renderRepo(body, state.repo);
    else await renderRepoDocument(body, state.repo, state.docId);
  } catch (err) {
    const p = document.createElement("p");
    p.className = "error";
    p.textContent = String(err);
    body.appendChild(p);
  }
}

function renderHeader(): HTMLElement {
  const header = document.createElement("header");
  const crumbs = document.createElement("nav");
  crumbs.className = "crumbs";

  if (state.kind === "home") {
    // Plain text, not a link — we're already on the home screen
    const title = document.createElement("span");
    title.className = "crumb-home";
    title.textContent = "Automerge Dev Tools";
    crumbs.appendChild(title);
  } else if (state.kind === "database" || state.kind === "repo") {
    // "Automerge Dev Tools" as a link back to home, no second crumb
    const home = document.createElement("a");
    home.href = "#";
    home.textContent = "Automerge Dev Tools";
    home.className = "crumb-home";
    home.onclick = (e) => {
      e.preventDefault();
      navigate({ kind: "home" });
    };
    crumbs.appendChild(home);
  } else if (state.kind === "document") {
    // "Automerge / [icon] <dbname>" — two links
    const home = document.createElement("a");
    home.href = "#";
    home.textContent = "Automerge";
    home.className = "crumb-home";
    home.onclick = (e) => {
      e.preventDefault();
      navigate({ kind: "home" });
    };
    crumbs.appendChild(home);
    crumbs.appendChild(sep());
    const dbLink = document.createElement("a");
    dbLink.href = "#";
    dbLink.className = "crumb-db";
    dbLink.appendChild(icon("database"));
    const dbName = document.createElement("span");
    dbName.textContent = state.db.name;
    dbLink.appendChild(dbName);
    const db = state.db;
    dbLink.onclick = (e) => {
      e.preventDefault();
      navigate({ kind: "database", db });
    };
    crumbs.appendChild(dbLink);
  } else if (state.kind === "repo-document") {
    // "Automerge / [icon] Repo <name>" — two links
    const home = document.createElement("a");
    home.href = "#";
    home.textContent = "Automerge";
    home.className = "crumb-home";
    home.onclick = (e) => {
      e.preventDefault();
      navigate({ kind: "home" });
    };
    crumbs.appendChild(home);
    crumbs.appendChild(sep());
    const link = document.createElement("a");
    link.href = "#";
    link.className = "crumb-db";
    link.appendChild(icon("database"));
    const label = document.createElement("span");
    label.textContent = state.repo.name;
    link.appendChild(label);
    const repo = state.repo;
    link.onclick = (e) => {
      e.preventDefault();
      navigate({ kind: "repo", repo });
    };
    crumbs.appendChild(link);
  }

  header.appendChild(crumbs);

  const reload = document.createElement("button");
  reload.className = "reload";
  reload.title = "Reload";
  reload.setAttribute("aria-label", "Reload");
  reload.appendChild(icon("reload"));
  reload.onclick = () => {
    reload.classList.add("spinning");
    void render();
  };
  header.appendChild(reload);

  return header;
}

function sep() {
  const s = document.createElement("span");
  s.className = "sep";
  s.textContent = "/";
  return s;
}

// ──────────────────────────── Home ────────────────────────────

async function renderHome(body: HTMLElement) {
  const openSection = document.createElement("section");
  openSection.className = "home-section";
  const openHead = document.createElement("h2");
  openHead.textContent = "Currently open";
  openSection.appendChild(openHead);
  const openBody = document.createElement("div");
  openBody.appendChild(loading("Checking for live repo…"));
  openSection.appendChild(openBody);
  body.appendChild(openSection);

  const idbSection = document.createElement("section");
  idbSection.className = "home-section";
  const idbHead = document.createElement("h2");
  idbHead.textContent = "Stored in IndexedDB";
  idbSection.appendChild(idbHead);
  const idbBody = document.createElement("div");
  idbBody.appendChild(loading("Scanning IndexedDB…"));
  idbSection.appendChild(idbBody);
  body.appendChild(idbSection);

  const [shim, dbs] = await Promise.all([probeShim(), enumerateDbs()]);

  openBody.innerHTML = "";
  if (shim) {
    const grid = document.createElement("div");
    grid.className = "grid";
    const card = document.createElement("button");
    card.className = "card";
    card.onclick = () => navigate({ kind: "repo", repo: shim });
    card.appendChild(icon("database"));
    const text = document.createElement("div");
    text.className = "card-text";
    const title = document.createElement("div");
    title.className = "title";
    title.textContent = shim.name;
    const sub = document.createElement("div");
    sub.className = "subtitle";
    sub.textContent = `${shim.docCount} document${shim.docCount === 1 ? "" : "s"}`;
    text.appendChild(title);
    text.appendChild(sub);
    card.appendChild(text);
    grid.appendChild(card);
    openBody.appendChild(grid);
  } else {
    openBody.appendChild(renderShimHelp());
  }

  idbBody.innerHTML = "";
  if (dbs.length === 0) {
    idbBody.appendChild(empty("No automerge-repo databases detected on this page."));
  } else {
    const grid = document.createElement("div");
    grid.className = "grid";
    for (const db of dbs) {
      const card = document.createElement("button");
      card.className = "card";
      card.onclick = () => navigate({ kind: "database", db });
      card.appendChild(icon("database"));
      const text = document.createElement("div");
      text.className = "card-text";
      const title = document.createElement("div");
      title.className = "title";
      title.textContent = db.name;
      const sub = document.createElement("div");
      sub.className = "subtitle";
      sub.textContent = `${db.docCount} document${db.docCount === 1 ? "" : "s"} · ${formatBytes(db.sizeBytes)}`;
      text.appendChild(title);
      text.appendChild(sub);
      card.appendChild(text);
      grid.appendChild(card);
    }
    idbBody.appendChild(grid);
  }
}

function renderShimHelp(): HTMLElement {
  const wrap = document.createElement("div");
  wrap.className = "shim-help";
  const p = document.createElement("p");
  p.className = "muted";
  p.textContent = "To get live access, expose your Automerge Repo in your app like this:";
  wrap.appendChild(p);
  const code = document.createElement("pre");
  code.className = "code";
  code.textContent = "window.__AUTOMERGE_DEVTOOLS_REPO__ = { repo }";
  wrap.appendChild(code);
  return wrap;
}

// ──────────────────────────── Repo (live) ─────────────────────

async function renderRepo(body: HTMLElement, repo: RepoInfo) {
  const head = document.createElement("div");
  head.className = "section-head";
  head.appendChild(icon("database"));
  const text = document.createElement("div");
  text.className = "card-text";
  const title = document.createElement("div");
  title.className = "title";
  title.textContent = repo.name;
  const sub = document.createElement("div");
  sub.className = "subtitle";
  sub.textContent = `${repo.docCount} document${repo.docCount === 1 ? "" : "s"}`;
  text.appendChild(title);
  text.appendChild(sub);
  head.appendChild(text);
  body.appendChild(head);

  body.appendChild(loading("Loading documents…"));
  const docs = await listRepoDocs();
  body.lastChild!.remove();

  if (docs.length === 0) {
    body.appendChild(empty("No documents open in this repo."));
    return;
  }

  const list = document.createElement("div");
  list.className = "doc-list";
  for (const d of docs) {
    const row = document.createElement("button");
    row.className = "doc-row";
    row.onclick = () => navigate({ kind: "repo-document", repo, docId: d.docId });
    row.appendChild(icon("document"));
    const id = document.createElement("div");
    id.className = "doc-id";
    id.textContent = d.docId;
    row.appendChild(id);
    const size = document.createElement("div");
    size.className = "doc-meta";
    size.textContent = formatBytes(d.sizeBytes);
    row.appendChild(size);
    list.appendChild(row);
  }
  body.appendChild(list);
}

async function renderRepoDocument(
  body: HTMLElement,
  _repo: RepoInfo,
  docId: string,
) {
  const head = document.createElement("div");
  head.className = "section-head";
  head.appendChild(icon("document"));
  const text = document.createElement("div");
  text.className = "card-text";
  const title = document.createElement("div");
  title.className = "title";
  title.textContent = docId;
  text.appendChild(title);
  head.appendChild(text);
  body.appendChild(head);

  const statusEl = document.createElement("p");
  statusEl.className = "muted";
  statusEl.textContent = "Connecting…";
  body.appendChild(statusEl);

  const editorHost = document.createElement("div");
  editorHost.className = "editor";
  body.appendChild(editorHost);

  let handle: DocHandle<unknown> | null = null;
  let onChange: (() => void) | null = null;
  viewCleanup = () => {
    if (handle && onChange) handle.off("change", onChange);
  };

  try {
    const repo = getPanelRepo();
    const url = stringifyAutomergeUrl({ documentId: docId as DocumentId });
    handle = await repo.find(url);
    await handle.whenReady();
  } catch (e) {
    statusEl.textContent = `Failed: ${String(e)}`;
    return;
  }

  statusEl.remove();

  let statsBar: HTMLElement | null = null;

  // Suppress editor.update() while a local edit is being applied so the
  // handle's "change" event (which fires synchronously from handle.change())
  // doesn't fight with the user's cursor position.
  let localChange = false;

  const update = () => {
    if (!handle) return;
    const doc = handle.doc();
    const stats = getDocStats(doc);
    if (!statsBar) {
      statsBar = renderStatsBar(stats, "live");
      body.insertBefore(statsBar, editorHost);
    } else {
      updateStatsBar(statsBar, stats);
    }
    if (editor && !localChange) editor.update({ json: toPlainJson(doc) as any });
  };

  const onEditorChange = (
    content: Content,
    _prev: Content,
    { contentErrors }: OnChangeStatus,
  ) => {
    if (contentErrors || !handle) return;
    // "json" mode — content has a .json property with the full tree.
    if (!("json" in content) || content.json === undefined) return;
    try {
      localChange = true;
      handle.change((doc: any) => {
        reconcile(doc, content.json);
      });
    } finally {
      localChange = false;
    }
  };

  editor = createJSONEditor({
    target: editorHost,
    props: {
      content: { json: toPlainJson(handle.doc()) },
      mode: Mode.tree,
      mainMenuBar: false,
      navigationBar: false,
      onChange: onEditorChange,
    },
  });
  update();

  onChange = () => update();
  handle.on("change", onChange);
}

// ──────────────────────────── Database ────────────────────────

async function renderDatabase(body: HTMLElement, db: DbCard) {
  const dbHead = document.createElement("div");
  dbHead.className = "section-head";
  dbHead.appendChild(icon("database"));
  const text = document.createElement("div");
  text.className = "card-text";
  const title = document.createElement("div");
  title.className = "title";
  title.textContent = db.name;
  const sub = document.createElement("div");
  sub.className = "subtitle";
  sub.textContent = `${db.docCount} document${db.docCount === 1 ? "" : "s"} · ${formatBytes(db.sizeBytes)}`;
  text.appendChild(title);
  text.appendChild(sub);
  dbHead.appendChild(text);
  body.appendChild(dbHead);

  body.appendChild(loading("Loading documents…"));
  const docs = await listDocs(db.name, db.storeName);
  body.lastChild!.remove();

  if (docs.length === 0) {
    body.appendChild(empty("No documents in this database."));
    return;
  }

  const list = document.createElement("div");
  list.className = "doc-list";
  for (const d of docs) {
    const row = document.createElement("button");
    row.className = "doc-row";
    row.onclick = () => navigate({ kind: "document", db, docId: d.docId });
    row.appendChild(icon("document"));
    const id = document.createElement("div");
    id.className = "doc-id";
    id.textContent = d.docId;
    row.appendChild(id);
    const size = document.createElement("div");
    size.className = "doc-meta";
    size.textContent = formatBytes(d.sizeBytes);
    row.appendChild(size);
    list.appendChild(row);
  }
  body.appendChild(list);
}

// ──────────────────────────── Document ────────────────────────

async function renderDocument(body: HTMLElement, db: DbCard, docId: string) {
  const head = document.createElement("div");
  head.className = "section-head";
  head.appendChild(icon("document"));
  const text = document.createElement("div");
  text.className = "card-text";
  const title = document.createElement("div");
  title.className = "title";
  title.textContent = docId;
  text.appendChild(title);
  head.appendChild(text);
  body.appendChild(head);

  const statusEl = document.createElement("p");
  statusEl.className = "muted";
  statusEl.textContent = "Loading…";
  body.appendChild(statusEl);

  const editorHost = document.createElement("div");
  editorHost.className = "editor";
  body.appendChild(editorHost);

  const chunks = await loadDocChunks(db.name, db.storeName, docId);
  if (chunks.length === 0) {
    statusEl.textContent = "No chunks found for this document.";
    return;
  }

  const binaries = chunks.map(base64ToBytes);
  const totalBytes = binaries.reduce((a, b) => a + b.byteLength, 0);

  let doc: Automerge.Doc<unknown>;
  try {
    doc = Automerge.load(binaries[0]);
    for (let i = 1; i < binaries.length; i++) {
      doc = Automerge.loadIncremental(doc, binaries[i]);
    }
  } catch (e) {
    statusEl.textContent = `Failed to load: ${String(e)}`;
    return;
  }

  statusEl.remove();

  const stats = getDocStats(doc);
  body.insertBefore(renderStatsBar(stats, "stored"), editorHost);

  editor = createJSONEditor({
    target: editorHost,
    props: {
      content: { json: toPlainJson(doc) },
      mode: Mode.tree,
      readOnly: true,
      mainMenuBar: false,
      navigationBar: false,
    },
  });
}

function toPlainJson(value: unknown): unknown {
  // Automerge docs contain proxies/Text/Counter wrappers. JSON round-trip is
  // the simplest way to get a plain tree for the editor.
  return JSON.parse(
    JSON.stringify(value, (_k, v) => {
      if (v instanceof Uint8Array) return `<Uint8Array ${v.byteLength}b>`;
      return v;
    }),
  );
}

/**
 * Recursively reconcile an Automerge proxy `target` to match `source` (plain
 * JSON from the editor). Only paths that actually differ produce Automerge ops.
 */
function reconcile(target: any, source: any) {
  if (target === source) return;
  if (
    source === null ||
    source === undefined ||
    typeof source !== "object" ||
    typeof target !== "object" ||
    target === null
  ) {
    // Primitive or null — caller handles assignment.
    return;
  }

  if (Array.isArray(source)) {
    // Truncate extra tail elements first (iterate backwards so indices stay valid).
    if (Array.isArray(target)) {
      for (let i = target.length - 1; i >= source.length; i--) {
        Automerge.deleteAt(target, i);
      }
    }
    for (let i = 0; i < source.length; i++) {
      if (i < target.length) {
        if (needsReplace(target[i], source[i])) {
          target[i] = structuredCloneJson(source[i]);
        } else {
          reconcile(target[i], source[i]);
        }
      } else {
        Automerge.insertAt(target, i, structuredCloneJson(source[i]));
      }
    }
    return;
  }

  // Plain object.
  const sourceKeys = new Set(Object.keys(source));
  for (const k of Object.keys(target)) {
    if (!sourceKeys.has(k)) delete target[k];
  }
  for (const k of sourceKeys) {
    if (!(k in target) || needsReplace(target[k], source[k])) {
      target[k] = structuredCloneJson(source[k]);
    } else {
      reconcile(target[k], source[k]);
    }
  }
}

/** True when the values differ and are not both containers we can recurse into. */
function needsReplace(a: any, b: any): boolean {
  if (a === b) return false;
  if (a === null || b === null || a === undefined || b === undefined) return true;
  if (typeof a !== typeof b) return true;
  if (typeof a !== "object") return a !== b;
  // Both objects/arrays — only replace if one is array and the other isn't.
  return Array.isArray(a) !== Array.isArray(b);
}

/** Deep-clone a JSON-safe value (no Automerge proxies). */
function structuredCloneJson(v: any): any {
  if (v === null || typeof v !== "object") return v;
  return JSON.parse(JSON.stringify(v));
}

// ──────────────────────────── Stats ──────────────────────────

type DocStats = {
  changes: number;
  sizeBytes: number;
  created: number | null;  // unix ms
  modified: number | null; // unix ms
};

function getDocStats(doc: Automerge.Doc<unknown>): DocStats {
  const raw = Automerge.getAllChanges(doc);
  const sizeBytes = JSON.stringify(doc).length;
  let created: number | null = null;
  let modified: number | null = null;
  for (const c of raw) {
    const decoded = Automerge.decodeChange(c);
    let t = decoded.time;
    if (t && t > 0) {
      // Automerge stores time as seconds since epoch; convert to ms
      if (t < 1e12) t = t * 1000;
      if (created === null || t < created) created = t;
      if (modified === null || t > modified) modified = t;
    }
  }
  return { changes: raw.length, sizeBytes, created, modified };
}

function renderStatsBar(stats: DocStats, status?: string): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "stats-bar";
  bar.appendChild(statCell("changes", String(stats.changes)));
  bar.appendChild(statCell("size", formatBytes(stats.sizeBytes)));
  bar.appendChild(statCell("modified", stats.modified ? formatRelativeTime(stats.modified) : "—"));
  bar.appendChild(statCell("created", stats.created ? formatRelativeTime(stats.created) : "—"));
  if (status) bar.appendChild(statCell("status", status));
  return bar;
}

function updateStatsBar(bar: HTMLElement, stats: DocStats) {
  const cells = bar.querySelectorAll<HTMLElement>(".stat-value");
  if (cells.length >= 4) {
    cells[0].textContent = String(stats.changes);
    cells[1].textContent = formatBytes(stats.sizeBytes);
    cells[2].textContent = stats.modified ? formatRelativeTime(stats.modified) : "—";
    cells[3].textContent = stats.created ? formatRelativeTime(stats.created) : "—";
  }
}

function statCell(label: string, value: string): HTMLElement {
  const cell = document.createElement("div");
  cell.className = "stat-cell";
  const lbl = document.createElement("div");
  lbl.className = "stat-label";
  lbl.textContent = label;
  const val = document.createElement("div");
  val.className = "stat-value";
  val.textContent = value;
  cell.appendChild(lbl);
  cell.appendChild(val);
  return cell;
}

function formatRelativeTime(ts: number): string {
  const now = Date.now();
  const diff = now - ts;
  if (diff < 0) return formatAbsDate(ts);
  const seconds = Math.floor(diff / 1000);
  if (seconds < 5) return "just now";
  if (seconds < 60) return `${seconds}s ago`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  return formatAbsDate(ts);
}

function formatAbsDate(ts: number): string {
  const d = new Date(ts);
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const now = new Date();
  const month = months[d.getMonth()];
  const day = d.getDate();
  if (d.getFullYear() !== now.getFullYear()) return `${month} ${day}, ${d.getFullYear()}`;
  return `${month} ${day}`;
}

// ──────────────────────────── Bridge ──────────────────────────

async function probeShim(): Promise<RepoInfo | null> {
  try {
    return await inspectedAsync<RepoInfo | null>(`
      const g = window.__AUTOMERGE_DEVTOOLS_REPO__;
      if (!g || !g.repo) return null;
      const handles = g.repo.handles || {};
      return {
        name: g.name || ("Repo for " + (window.location.host || "this page")),
        docCount: Object.keys(handles).length,
      };
    `);
  } catch {
    return null;
  }
}

async function listRepoDocs(): Promise<{ docId: string; sizeBytes: number }[]> {
  return inspectedAsync<{ docId: string; sizeBytes: number }[]>(`
    const g = window.__AUTOMERGE_DEVTOOLS_REPO__;
    if (!g || !g.repo) return [];
    const handles = g.repo.handles || {};
    return Object.keys(handles).map((docId) => {
      const h = handles[docId];
      const doc = h && typeof h.docSync === "function" ? h.docSync() : null;
      const sizeBytes = doc ? JSON.stringify(doc).length : 0;
      return { docId, sizeBytes };
    }).sort((a, b) => b.sizeBytes - a.sizeBytes);
  `);
}

async function enumerateDbs(): Promise<DbCard[]> {
  const raw = await inspectedAsync<
    Array<{
      name: string;
      version: number | null;
      stores: Array<{
        name: string;
        sizeBytes: number;
        docCount: number;
        isAutomerge: boolean;
      }>;
    }>
  >(`
    const wrap = (req) => new Promise((res, rej) => {
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const infos = (typeof indexedDB.databases === "function") ? await indexedDB.databases() : [];
    const out = [];
    for (const info of infos) {
      if (!info.name) continue;
      try {
        const db = await wrap(indexedDB.open(info.name));
        const storeSummaries = [];
        for (const s of Array.from(db.objectStoreNames)) {
          try {
            const tx = db.transaction(s, "readonly");
            const os = tx.objectStore(s);
            let hasAdapterId = false;
            let chunkLike = 0;
            let sizeBytes = 0;
            const docIds = new Set();
            await new Promise((res, rej) => {
              const req = os.openCursor();
              req.onerror = () => rej(req.error);
              req.onsuccess = () => {
                const cursor = req.result;
                if (!cursor) return res(undefined);
                const k = cursor.key;
                const v = cursor.value;
                if (Array.isArray(k) && k.length === 1 && k[0] === "storage-adapter-id") {
                  hasAdapterId = true;
                }
                if (Array.isArray(k) && k.length >= 2) {
                  if (k[1] === "snapshot" || k[1] === "incremental") {
                    chunkLike++;
                    if (typeof k[0] === "string") docIds.add(k[0]);
                    if (v && v.binary && typeof v.binary.byteLength === "number") {
                      sizeBytes += v.binary.byteLength;
                    }
                  }
                }
                cursor.continue();
              };
            });
            storeSummaries.push({
              name: s,
              sizeBytes,
              docCount: docIds.size,
              isAutomerge: hasAdapterId || chunkLike > 0,
            });
          } catch (e) {
            storeSummaries.push({ name: s, sizeBytes: 0, docCount: 0, isAutomerge: false });
          }
        }
        db.close();
        out.push({ name: info.name, version: info.version ?? null, stores: storeSummaries });
      } catch (e) {}
    }
    return out;
  `);

  const cards: DbCard[] = [];
  for (const db of raw) {
    const store = db.stores.find((s) => s.isAutomerge);
    if (!store) continue;
    cards.push({
      name: db.name,
      version: db.version,
      storeName: store.name,
      docCount: store.docCount,
      sizeBytes: store.sizeBytes,
    });
  }
  return cards;
}

async function listDocs(dbName: string, storeName: string): Promise<DocRow[]> {
  return inspectedAsync<DocRow[]>(`
    const wrap = (req) => new Promise((res, rej) => {
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const db = await wrap(indexedDB.open(${JSON.stringify(dbName)}));
    const tx = db.transaction(${JSON.stringify(storeName)}, "readonly");
    const os = tx.objectStore(${JSON.stringify(storeName)});
    const map = new Map();
    await new Promise((res, rej) => {
      const req = os.openCursor();
      req.onerror = () => rej(req.error);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return res(undefined);
        const k = cursor.key;
        const v = cursor.value;
        if (Array.isArray(k) && k.length >= 2 && typeof k[0] === "string" &&
            (k[1] === "snapshot" || k[1] === "incremental")) {
          const row = map.get(k[0]) || { docId: k[0], sizeBytes: 0, chunkCount: 0 };
          row.chunkCount++;
          if (v && v.binary && typeof v.binary.byteLength === "number") {
            row.sizeBytes += v.binary.byteLength;
          }
          map.set(k[0], row);
        }
        cursor.continue();
      };
    });
    db.close();
    return Array.from(map.values()).sort((a, b) => b.sizeBytes - a.sizeBytes);
  `);
}

async function loadDocChunks(
  dbName: string,
  storeName: string,
  docId: string,
): Promise<string[]> {
  return inspectedAsync<string[]>(`
    const wrap = (req) => new Promise((res, rej) => {
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const toB64 = (u8) => {
      let s = "";
      for (let i = 0; i < u8.length; i++) s += String.fromCharCode(u8[i]);
      return btoa(s);
    };
    const db = await wrap(indexedDB.open(${JSON.stringify(dbName)}));
    const tx = db.transaction(${JSON.stringify(storeName)}, "readonly");
    const os = tx.objectStore(${JSON.stringify(storeName)});
    // Snapshots first, then incrementals.
    const snapshots = [];
    const incrementals = [];
    await new Promise((res, rej) => {
      const range = IDBKeyRange.bound([${JSON.stringify(docId)}], [${JSON.stringify(docId)}, []]);
      const req = os.openCursor(range);
      req.onerror = () => rej(req.error);
      req.onsuccess = () => {
        const cursor = req.result;
        if (!cursor) return res(undefined);
        const k = cursor.key;
        const v = cursor.value;
        if (Array.isArray(k) && k[0] === ${JSON.stringify(docId)} && v && v.binary) {
          const bytes = v.binary instanceof Uint8Array ? v.binary : new Uint8Array(v.binary);
          if (k[1] === "snapshot") snapshots.push(toB64(bytes));
          else if (k[1] === "incremental") incrementals.push(toB64(bytes));
        }
        cursor.continue();
      };
    });
    db.close();
    return snapshots.concat(incrementals);
  `);
}

// ──────────────────────────── Eval shim ──────────────────────

async function inspectedAsync<T>(body: string): Promise<T> {
  const token = `__amdt_${Math.random().toString(36).slice(2)}`;
  await inspectedEval(`
    (() => {
      window[${JSON.stringify(token)}] = { pending: true };
      (async () => {
        try {
          const result = await (async () => { ${body} })();
          window[${JSON.stringify(token)}] = { done: true, result };
        } catch (e) {
          window[${JSON.stringify(token)}] = { done: true, error: String((e && e.stack) || e) };
        }
      })();
    })();
    undefined;
  `);
  for (let i = 0; i < 600; i++) {
    const state = await inspectedEval<any>(`window[${JSON.stringify(token)}] || null`);
    if (state && state.done) {
      await inspectedEval(`delete window[${JSON.stringify(token)}]; undefined;`);
      if (state.error) throw new Error(state.error);
      return state.result as T;
    }
    await sleep(50);
  }
  throw new Error("inspectedAsync timed out after 30s");
}

async function inspectedEval<T = unknown>(expr: string): Promise<T> {
  // Firefox's browser.* returns a Promise<[result, exceptionInfo]>.
  // Chrome's chrome.* is callback-based (the Promise form, when it exists,
  // resolves to undefined). We pass an explicit callback as the third arg
  // (Chrome uses it; Firefox ignores extra args) and also handle the Promise
  // return (Firefox). Whichever fires first wins.
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const handle = (result: T, errorInfo?: any) => {
      if (settled) return;
      settled = true;
      if (errorInfo && (errorInfo.isException || errorInfo.isError)) {
        reject(new Error(errorInfo.value || "eval failed"));
      } else {
        resolve(result);
      }
    };
    const ret = (browser.devtools.inspectedWindow as any).eval(
      expr,
      {},
      (result: any, errorInfo: any) => handle(result as T, errorInfo),
    );
    if (ret && typeof ret.then === "function") {
      ret.then(
        (raw: any) => {
          if (Array.isArray(raw)) handle(raw[0] as T, raw[1]);
          else handle(raw as T);
        },
        (err: any) => { if (!settled) { settled = true; reject(err); } },
      );
    }
  });
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

// ──────────────────────────── Helpers ────────────────────────

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n}b`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)}k`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)}MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(1)}GB`;
}

function loading(msg: string) {
  const p = document.createElement("p");
  p.className = "muted";
  p.textContent = msg;
  return p;
}

function empty(msg: string) {
  const p = document.createElement("p");
  p.className = "muted";
  p.textContent = msg;
  return p;
}

function icon(kind: "database" | "document" | "reload"): SVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 1200 1200");
  svg.setAttribute("class", `icon icon-${kind}`);
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  const d =
    kind === "database" ? DATABASE_PATH : kind === "document" ? DOCUMENT_PATH : RELOAD_PATH;
  path.setAttribute("d", d);
  svg.appendChild(path);
  if (kind === "document") {
    for (const d of DOCUMENT_LINES) {
      const p = document.createElementNS("http://www.w3.org/2000/svg", "path");
      p.setAttribute("d", d);
      svg.appendChild(p);
    }
  }
  return svg;
}

const RELOAD_PATH =
  "m1140 580-150 200c-9.4492 12.574-24.27 19.996-40.004 19.996s-30.555-7.4219-40.004-19.996l-150-200c-16.566-22.094-12.086-53.441 9.9961-69.996 22.105-16.602 53.441-12.086 70.008 9.9844l60 80.008c0-206.79-168.23-375-375-375s-375 168.21-375 375 168.23 375 375 375c27.613 0 50 22.387 50 50s-22.387 50-50 50c-261.91 0-475-213.09-475-475s213.09-475 475-475 475 213.09 475 475l59.996-80.008c16.578-22.07 47.938-26.586 70.008-9.9844 22.082 16.555 26.562 47.902 10 69.996z";

const DATABASE_PATH =
  "m599.9 0c-131.34 0-250.31 18.516-339.66 49.875-44.672 15.656-82.078 34.359-110.67 58.078s-49.922 55.031-49.922 91.922v823.5-0.046875c0.046874 12.188 6 23.578 15.891 30.562 8.7656 14.344 20.531 27.234 33.984 38.391 28.594 23.719 65.953 42.469 110.67 58.172 89.391 31.359 208.31 49.594 339.66 49.594 131.34 0 250.22-18.234 339.61-49.594 44.672-15.656 82.125-34.453 110.72-58.172 27.844-23.062 48.938-53.672 50.016-89.297v-0.14062h0.046875c0.046875-0.89062 0.09375-1.7812 0.09375-2.7188v-800.26c0-36.844-21.516-68.203-50.109-91.922s-66.047-42.422-110.72-58.078c-89.391-31.359-208.26-49.875-339.61-49.875zm0 75.047c124.26 0 236.86 17.953 315 45.328 39.047 13.688 69.188 30.047 87.469 45.188 18.234 15.141 23.016 26.297 23.016 34.266s-4.7344 19.219-23.016 34.359c-18.234 15.141-48.375 31.406-87.469 45.094-78.141 27.422-190.74 45.422-315 45.422-124.26 0-236.58-18-314.72-45.422-39.047-13.688-69.562-30-87.797-45.094-18.234-15.141-22.641-26.391-22.641-34.359s4.3594-19.125 22.641-34.266c18.234-15.141 48.75-31.5 87.797-45.188 78.141-27.422 190.45-45.328 314.72-45.328zm425.44 235.03v156.66c0 7.9688-4.7344 19.125-23.016 34.266-18.234 15.141-48.375 31.406-87.469 45.094-78.141 27.422-190.74 45.422-315 45.422s-236.58-18-314.72-45.422c-39.047-13.688-69.562-30-87.797-45.094-18.234-15.141-22.641-26.297-22.641-34.266v-156.52c24.234 15.422 52.875 28.5 85.453 39.938 89.391 31.359 208.31 49.594 339.66 49.594 131.35 0 250.22-18.234 339.61-49.594 32.719-11.484 61.547-24.562 85.828-40.078zm0 266.58v156.56c0 7.9688-4.7344 19.219-23.016 34.359-18.234 15.141-48.375 31.406-87.469 45.094-78.141 27.422-190.74 45.422-315 45.422s-236.58-18-314.72-45.422c-39.047-13.688-69.562-30-87.797-45.094-18.234-15.141-22.641-26.391-22.641-34.359v-156.42c24.234 15.422 52.875 28.5 85.453 39.938 89.391 31.359 208.31 49.781 339.66 49.781 131.35 0 250.22-18.469 339.61-49.781 32.719-11.484 61.547-24.562 85.828-40.078zm0 266.81v156.66c0 7.9688-4.7344 19.125-23.016 34.266-18.234 15.141-48.375 31.5-87.469 45.188-78.141 27.422-190.74 45.328-315 45.328s-236.58-17.953-314.72-45.328c-39.047-13.688-69.562-30.047-87.797-45.188-18.234-15.141-22.641-26.297-22.641-34.266v-156.52c24.234 15.422 52.875 28.547 85.453 39.984 89.391 31.359 208.31 49.5 339.66 49.5 131.35 0 250.22-18.141 339.61-49.5 32.719-11.484 61.547-24.656 85.828-40.125z";

const DOCUMENT_PATH =
  "m1023.1 285.59c-1.2695-3.043-3.1055-5.7773-5.4023-8.0664l-199.96-199.96c-2.293-2.2969-5.0312-4.1328-8.0742-5.4023-3.0195-1.2617-6.2812-1.9414-9.6172-1.9414h-550c-20.031 0-38.867 7.8125-53.027 21.973-14.172 14.16-21.973 33.008-21.973 53.027v900c0 41.359 33.641 75 75 75h700c19.738 0 39.062-8.0078 53.027-21.973 14.172-14.16 21.973-33.008 21.973-53.027v-750c0-3.3438-0.68359-6.6094-1.9453-9.6289zm-198.05-130.02 114.65 114.65h-89.648c-13.781 0-25-11.207-25-25zm142.68 907.32c-4.6641 4.6641-11.098 7.3242-17.676 7.3242h-700c-13.781 0-25-11.207-25-25v-900c0-6.5664 2.6719-13.012 7.3242-17.676 4.6641-4.6641 11.098-7.3242 17.676-7.3242h525v125c0 41.359 33.641 75 75 75h125v725c0 6.5664-2.6719 13.012-7.3242 17.676z";

const DOCUMENT_LINES = [
  "m325 295.22c0-13.82 11.195-25 25-25h350c13.805 0 25 11.18 25 25 0 13.82-11.195 25-25 25h-350c-13.805 0-25-11.18-25-25z",
  "m875 495.22c0 13.82-11.195 25-25 25h-500c-13.805 0-25-11.18-25-25 0-13.82 11.195-25 25-25h500c13.805 0 25 11.184 25 25z",
  "m875 695.22c0 13.82-11.195 25-25 25h-500c-13.805 0-25-11.18-25-25 0-13.82 11.195-25 25-25h500c13.805 0 25 11.184 25 25z",
  "m875 895.22c0 13.82-11.195 25-25 25h-500c-13.805 0-25-11.18-25-25 0-13.82 11.195-25 25-25h500c13.805 0 25 11.184 25 25z",
];

void render();
