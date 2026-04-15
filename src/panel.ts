import * as Automerge from "@automerge/automerge";

type StoreSummary = {
  count: number;
  sampleKeys: unknown[];
  hasStorageAdapterId: boolean;
  automergeKeyCount: number;
};

type DbSummary = {
  name: string;
  version: number | null;
  stores: Record<string, StoreSummary>;
  error?: string;
};

const statusEl = document.getElementById("status")!;
const resultsEl = document.getElementById("results")!;

async function main() {
  const probe = Automerge.init();
  statusEl.textContent = `Automerge loaded (empty doc has ${Automerge.getHeads(probe).length} heads).`;

  try {
    const dbs = await enumerateIndexedDb();
    render(dbs);
  } catch (err) {
    resultsEl.textContent = `Failed to read IndexedDB: ${String(err)}`;
  }
}

// inspectedWindow.eval cannot return Promises, so we kick off async work in
// the page, stash the result on window, and poll for it.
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
  for (let i = 0; i < 200; i++) {
    const state = await inspectedEval<any>(`window[${JSON.stringify(token)}] || null`);
    if (state && state.done) {
      await inspectedEval(`delete window[${JSON.stringify(token)}]; undefined;`);
      if (state.error) throw new Error(state.error);
      return state.result as T;
    }
    await sleep(50);
  }
  throw new Error("inspectedAsync timed out after 10s");
}

function inspectedEval<T = unknown>(expr: string): Promise<T> {
  return new Promise((resolve, reject) => {
    browser.devtools.inspectedWindow.eval(expr, (result, errorInfo) => {
      if (errorInfo && (errorInfo.isException || errorInfo.isError)) {
        reject(new Error(errorInfo.value || "eval failed"));
      } else {
        resolve(result as T);
      }
    });
  });
}

function sleep(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

async function enumerateIndexedDb(): Promise<DbSummary[]> {
  return inspectedAsync<DbSummary[]>(`
    const wrap = (req) => new Promise((res, rej) => {
      req.onsuccess = () => res(req.result);
      req.onerror = () => rej(req.error);
    });
    const serializeKey = (k) => {
      if (k == null) return k;
      if (Array.isArray(k)) return k.map(serializeKey);
      if (typeof k === "object") {
        if (k instanceof Uint8Array || k instanceof ArrayBuffer) return "<binary>";
        try { return JSON.parse(JSON.stringify(k)); } catch { return String(k); }
      }
      return k;
    };
    const infos = (typeof indexedDB.databases === "function") ? await indexedDB.databases() : [];
    const out = [];
    for (const info of infos) {
      if (!info.name) continue;
      try {
        const db = await wrap(indexedDB.open(info.name));
        const stores = Array.from(db.objectStoreNames);
        const storeInfo = {};
        for (const s of stores) {
          try {
            const tx = db.transaction(s, "readonly");
            const os = tx.objectStore(s);
            const count = await wrap(os.count());
            const keys = await wrap(os.getAllKeys());
            let hasStorageAdapterId = false;
            let automergeKeyCount = 0;
            for (const k of keys) {
              if (Array.isArray(k) && k.length === 1 && k[0] === "storage-adapter-id") {
                hasStorageAdapterId = true;
              }
              if (
                Array.isArray(k) && k.length >= 2 &&
                (k[1] === "snapshot" || k[1] === "incremental" || k[1] === "sync-state")
              ) {
                automergeKeyCount++;
              }
            }
            storeInfo[s] = {
              count,
              sampleKeys: keys.slice(0, 5).map(serializeKey),
              hasStorageAdapterId,
              automergeKeyCount,
            };
          } catch (e) {
            storeInfo[s] = { count: -1, sampleKeys: [], hasStorageAdapterId: false, automergeKeyCount: 0, error: String(e) };
          }
        }
        db.close();
        out.push({ name: info.name, version: info.version ?? null, stores: storeInfo });
      } catch (e) {
        out.push({ name: info.name, version: info.version ?? null, stores: {}, error: String(e) });
      }
    }
    return out;
  `);
}

function render(dbs: DbSummary[]) {
  resultsEl.innerHTML = "";
  if (dbs.length === 0) {
    resultsEl.textContent = "No IndexedDB databases found on this page.";
    return;
  }

  const automerge = dbs.filter(looksLikeAutomergeRepo);
  const others = dbs.filter((d) => !looksLikeAutomergeRepo(d));

  if (automerge.length === 0) {
    const p = document.createElement("p");
    p.textContent = "No automerge-repo databases detected on this page.";
    resultsEl.appendChild(p);
  }
  for (const db of automerge) resultsEl.appendChild(renderDb(db, true));

  if (others.length > 0) {
    const wrap = document.createElement("details");
    const sum = document.createElement("summary");
    sum.textContent = `Other IndexedDB databases (${others.length})`;
    wrap.appendChild(sum);
    for (const db of others) wrap.appendChild(renderDb(db, false));
    resultsEl.appendChild(wrap);
  }
}

function renderDb(db: DbSummary, isAutomerge: boolean): HTMLElement {
  const section = document.createElement("section");
  const h = document.createElement("h2");
  h.textContent = `${db.name}  (v${db.version ?? "?"})`;
  if (isAutomerge) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = "automerge-repo";
    h.appendChild(badge);
  }
  section.appendChild(h);

    if (db.error) {
      const p = document.createElement("p");
      p.className = "error";
      p.textContent = db.error;
      section.appendChild(p);
    }

    for (const [storeName, summary] of Object.entries(db.stores)) {
      const d = document.createElement("details");
      const sum = document.createElement("summary");
      sum.textContent = `${storeName} — ${summary.count} entr${summary.count === 1 ? "y" : "ies"}`;
      d.appendChild(sum);
      const pre = document.createElement("pre");
      pre.textContent = JSON.stringify(summary.sampleKeys, null, 2);
      d.appendChild(pre);
      section.appendChild(d);
    }
  return section;
}

function looksLikeAutomergeRepo(db: DbSummary): boolean {
  // The automerge-repo IndexedDB adapter defaults to db "automerge" / store
  // "documents", but both are user-overridable. Fingerprint by *content*:
  // every adapter instance writes a ["storage-adapter-id"] entry, and doc
  // chunks use keys [docId, "snapshot"|"incremental"|"sync-state", hash].
  return Object.values(db.stores).some(
    (s) => s.hasStorageAdapterId || s.automergeKeyCount > 0,
  );
}

main();
