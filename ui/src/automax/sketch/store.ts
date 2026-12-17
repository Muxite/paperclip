// automax patch: sketch library with autosave and version history, kept in the
// browser's IndexedDB (room for images; localStorage tops out near 5 MB). Every
// sketch is kept after it is attached, so it can be reopened and worked on later,
// and each one carries a thinned list of snapshots to go back to. No Excalidraw
// imports here: scenes are stored as the JSON string Excalidraw serializes.

export type VersionReason =
  | "auto" // periodic checkpoint while drawing
  | "opened" // state when the sketch was opened, so a session can be rolled back whole
  | "before-clear"
  | "before-restore"
  | "before-open-file"
  | "before-layout"
  | "attached";

export const REASON_LABEL: Record<VersionReason, string> = {
  auto: "Autosave",
  opened: "Opened",
  "before-clear": "Before clear",
  "before-restore": "Before restore",
  "before-open-file": "Before opening a file",
  "before-layout": "Before layout change",
  attached: "Attached",
};

export interface SketchRecord {
  id: string;
  name: string;
  preset: string;
  createdAt: number;
  updatedAt: number;
  /** Excalidraw scene version when last saved; tells "changed since X" cheaply. */
  rev: number;
  /** Drawn elements (frames and guides not counted). */
  count: number;
  /** Panels when it is a storyboard. */
  panels: number;
  attachedAt?: number;
  attachedRev?: number;
  scene: string;
}

export interface VersionRecord {
  id: string;
  sketchId: string;
  at: number;
  reason: VersionReason;
  rev: number;
  count: number;
  panels: number;
  scene: string;
}

/** Minimal table storage: IndexedDB in the browser, a Map in tests and as a fallback. */
export interface SketchBackend {
  all<T>(table: "sketches" | "versions"): Promise<T[]>;
  get<T>(table: "sketches" | "versions", id: string): Promise<T | undefined>;
  put<T extends { id: string }>(table: "sketches" | "versions", value: T): Promise<void>;
  del(table: "sketches" | "versions", ids: string[]): Promise<void>;
}

export const MAX_SKETCHES = 60;
export const MAX_VERSIONS = 80;
/** Snapshot while drawing at most this often. */
export const CHECKPOINT_MS = 60_000;

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

/**
 * Which snapshots to drop so history stays useful but bounded: everything from the
 * last 30 minutes, then one per 10 minutes for a day, then one per hour. Attached
 * and "before ..." safety snapshots are kept longer than autosaves (they mark the
 * moments people come back for), but everything is capped at MAX_VERSIONS.
 */
export function pruneVersions(versions: readonly VersionRecord[], now: number): string[] {
  const newest = [...versions].sort((a, b) => b.at - a.at);
  const keep = new Set<string>();
  const buckets = new Set<string>();
  for (const v of newest) {
    const age = now - v.at;
    if (age <= 30 * MIN || v.reason !== "auto") { keep.add(v.id); continue; }
    const size = age <= DAY ? 10 * MIN : HOUR;
    const bucket = `${size}:${Math.floor(v.at / size)}`;
    if (buckets.has(bucket)) continue;
    buckets.add(bucket);
    keep.add(v.id);
  }
  // Over the cap: drop the oldest autosaves first, then the oldest of anything.
  let kept = newest.filter(v => keep.has(v.id));
  while (kept.length > MAX_VERSIONS) {
    const victim = [...kept].reverse().find(v => v.reason === "auto") ?? kept[kept.length - 1];
    kept = kept.filter(v => v !== victim);
  }
  const final = new Set(kept.map(v => v.id));
  return versions.filter(v => !final.has(v.id)).map(v => v.id);
}

/** Should the current state be snapshotted as an autosave? */
export function dueForCheckpoint(last: Pick<VersionRecord, "at" | "rev"> | undefined, rev: number, now: number): boolean {
  if (!last) return true;
  return last.rev !== rev && now - last.at >= CHECKPOINT_MS;
}

export function newId(prefix: string): string {
  const rand = typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID().slice(0, 8)
    : Math.random().toString(36).slice(2, 10);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}

export function defaultName(storyboard: boolean, at = new Date()): string {
  const month = at.toLocaleString("en", { month: "short" });
  const p = (n: number) => String(n).padStart(2, "0");
  return `${storyboard ? "Storyboard" : "Sketch"} ${month} ${at.getDate()} ${p(at.getHours())}:${p(at.getMinutes())}`;
}

export class SketchStore {
  constructor(private readonly db: SketchBackend) {}

  async list(): Promise<SketchRecord[]> {
    const all = await this.db.all<SketchRecord>("sketches");
    return all.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  get(id: string) {
    return this.db.get<SketchRecord>("sketches", id);
  }

  /** Save a sketch; past MAX_SKETCHES, the least recently touched ones go. */
  async save(sketch: SketchRecord): Promise<void> {
    await this.db.put("sketches", sketch);
    const all = await this.list();
    if (all.length <= MAX_SKETCHES) return;
    const drop = all.slice(MAX_SKETCHES).filter(s => s.id !== sketch.id);
    await this.remove(drop.map(s => s.id));
  }

  async remove(ids: string[]): Promise<void> {
    if (ids.length === 0) return;
    const gone = new Set(ids);
    const versions = await this.db.all<VersionRecord>("versions");
    await this.db.del("versions", versions.filter(v => gone.has(v.sketchId)).map(v => v.id));
    await this.db.del("sketches", ids);
  }

  async versions(sketchId: string): Promise<VersionRecord[]> {
    const all = await this.db.all<VersionRecord>("versions");
    return all.filter(v => v.sketchId === sketchId).sort((a, b) => b.at - a.at);
  }

  /** Add a snapshot unless the newest one already holds this exact state. */
  async snapshot(sketch: SketchRecord, reason: VersionReason, now = Date.now()): Promise<VersionRecord | null> {
    const existing = await this.versions(sketch.id);
    const head = existing[0];
    if (head && head.rev === sketch.rev && head.scene === sketch.scene) {
      // Same state: upgrade an autosave's reason so meaningful labels win.
      if (reason !== "auto" && head.reason === "auto") await this.db.put("versions", { ...head, reason });
      return null;
    }
    const version: VersionRecord = {
      id: newId("v"),
      sketchId: sketch.id,
      at: now,
      reason,
      rev: sketch.rev,
      count: sketch.count,
      panels: sketch.panels,
      scene: sketch.scene,
    };
    await this.db.put("versions", version);
    await this.db.del("versions", pruneVersions([version, ...existing], now));
    return version;
  }
}

export function memoryBackend(): SketchBackend {
  const tables = { sketches: new Map<string, unknown>(), versions: new Map<string, unknown>() };
  return {
    async all<T>(table: "sketches" | "versions") { return [...tables[table].values()] as T[]; },
    async get<T>(table: "sketches" | "versions", id: string) { return tables[table].get(id) as T | undefined; },
    async put(table, value) { tables[table].set(value.id, structuredClone(value)); },
    async del(table, ids) { for (const id of ids) tables[table].delete(id); },
  };
}

const DB_NAME = "automax-sketch";

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function indexedDbBackend(): SketchBackend | null {
  if (typeof indexedDB === "undefined") return null;
  let opened: Promise<IDBDatabase> | null = null;
  const open = () => {
    opened ??= new Promise<IDBDatabase>((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("sketches")) db.createObjectStore("sketches", { keyPath: "id" });
        if (!db.objectStoreNames.contains("versions")) db.createObjectStore("versions", { keyPath: "id" });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => { opened = null; reject(req.error); };
    });
    return opened;
  };
  const tx = async (table: string, mode: IDBTransactionMode) => (await open()).transaction(table, mode).objectStore(table);
  const done = (store: IDBObjectStore) => new Promise<void>((resolve, reject) => {
    store.transaction.oncomplete = () => resolve();
    store.transaction.onerror = () => reject(store.transaction.error);
    store.transaction.onabort = () => reject(store.transaction.error);
  });
  return {
    async all<T>(table: "sketches" | "versions") { return request((await tx(table, "readonly")).getAll()) as Promise<T[]>; },
    async get<T>(table: "sketches" | "versions", id: string) { return request((await tx(table, "readonly")).get(id)) as Promise<T | undefined>; },
    async put(table, value) {
      const store = await tx(table, "readwrite");
      store.put(value);
      await done(store);
    },
    async del(table, ids) {
      if (ids.length === 0) return;
      const store = await tx(table, "readwrite");
      for (const id of ids) store.delete(id);
      await done(store);
    },
  };
}

let shared: SketchStore | null = null;
/** The browser's sketch store (IndexedDB, or memory when IndexedDB is unavailable). */
export function sketchStore(): SketchStore {
  shared ??= new SketchStore(indexedDbBackend() ?? memoryBackend());
  return shared;
}
