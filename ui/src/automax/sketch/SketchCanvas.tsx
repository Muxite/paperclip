// automax patch: full-screen sketch pad (Excalidraw, MIT) for telling an agent what
// you mean with a drawing. Loaded lazily from SketchDialog so the composer never
// pays for the canvas bundle until someone opens it.
//
// Sketches live in a browser library (store.ts): autosaved as you draw, kept after
// they are attached, with snapshots to go back to. Clear, restore and layout changes
// go through Excalidraw's undo stack, so Ctrl+Z backs out of them too. Storyboard
// layouts are grids of Excalidraw frames ("panels").
import { useCallback, useEffect, useRef, useState } from "react";
import {
  CaptureUpdateAction,
  Excalidraw,
  convertToExcalidrawElements,
  exportToBlob,
  hashElementsVersion,
  loadFromBlob,
  restoreElements,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { FolderOpen, History, Loader2, Plus, RotateCcw, Send, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { EXCALIDRAW_PNG_KEYWORD, asciiJson, insertPngText } from "./pngText";
import { SketchHistory } from "./SketchHistory";
import {
  type SketchRecord,
  type VersionReason,
  type VersionRecord,
  defaultName,
  dueForCheckpoint,
  newId,
  sketchStore,
} from "./store";
import {
  FRAME_MARK,
  PANEL_MARK,
  SKETCH_FRAMES,
  isStoryboard,
  nextPanelSlot,
  orderPanels,
  panelSlots,
  sketchNote,
  summarizeSketch,
  type SketchElement,
} from "./summary";

// Fonts are served from our own ui-dist (tailnet only); CDN is only a fallback.
(window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";

/** v1 kept a single draft here; it is imported into the library once. */
const LEGACY_DRAFT_KEY = "automax.sketch.draft.v1";
const PRESET_KEY = "automax.sketch.frame.v1";
const CURRENT_KEY = "automax.sketch.current.v2";
/** Synchronous copy written when the tab hides, in case IndexedDB did not finish. */
const MIRROR_KEY = "automax.sketch.mirror.v2";
const SAVE_DEBOUNCE_MS = 500;

export interface SketchResult {
  files: File[];
  note: string;
}

type Scene = Parameters<NonNullable<ExcalidrawImperativeAPI["updateScene"]>>[0];
type Elements = NonNullable<Scene["elements"]>;
type AnyElement = Elements[number];
type SaveState = { kind: "idle" } | { kind: "saving" } | { kind: "saved"; at: number } | { kind: "error"; message: string };

function readStore(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function writeStore(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch { /* private mode or full: the IndexedDB copy still exists */ }
}

function isGuide(el: { type: string; customData?: Record<string, unknown> }) {
  return el.customData?.[FRAME_MARK] !== undefined;
}
function isPanel(el: { type: string; isDeleted?: boolean }) {
  return el.type === "frame" && !el.isDeleted;
}
/** Something the person drew (not a guide box or a panel outline). */
function isDrawn(el: { type: string; isDeleted?: boolean; customData?: Record<string, unknown> }) {
  return !el.isDeleted && !isGuide(el) && el.type !== "frame";
}

function guideElements(presetId: string): Elements {
  const preset = SKETCH_FRAMES.find(p => p.id === presetId);
  if (!preset || preset.width === 0 || preset.panels) return [];
  const [el] = convertToExcalidrawElements([{
    type: "rectangle",
    x: 0,
    y: 0,
    width: preset.width,
    height: preset.height,
    strokeColor: "#868e96",
    backgroundColor: "transparent",
    strokeStyle: "dashed",
    strokeWidth: 1,
    roughness: 0,
  }]);
  return [{ ...el, locked: true, customData: { [FRAME_MARK]: preset.label } }] as Elements;
}

function panelElement(presetId: string, box: { x: number; y: number; width: number; height: number }, name: string): AnyElement {
  const preset = SKETCH_FRAMES.find(p => p.id === presetId);
  const [el] = convertToExcalidrawElements([{ type: "frame", children: [], name, ...box }]);
  return { ...el, customData: { [PANEL_MARK]: preset?.label ?? "Storyboard" } } as AnyElement;
}

/** The starting elements for a layout: a guide box, a grid of panels, or nothing. */
function layoutElements(presetId: string): Elements {
  if (!isStoryboard(presetId)) return guideElements(presetId);
  return panelSlots(presetId).map((box, i) => panelElement(presetId, box, String(i + 1))) as Elements;
}

/** Name panels 1..n in reading order, leaving names people typed alone. */
function renumberPanels(elements: readonly AnyElement[]): AnyElement[] | null {
  const panels = orderPanels(elements.filter(isPanel) as (AnyElement & { name: string | null })[]);
  const rename = new Map<string, string>();
  panels.forEach((p, i) => {
    const name = (p.name ?? "").trim();
    if (/^(frame|panel)?\s*\d*$/i.test(name) && name !== String(i + 1)) rename.set(p.id, String(i + 1));
  });
  if (rename.size === 0) return null;
  return elements.map(el => rename.has(el.id)
    ? { ...el, name: rename.get(el.id), version: el.version + 1, versionNonce: Math.floor(Math.random() * 2 ** 31) } as AnyElement
    : el);
}

/** Fit the drawing in view, leaving room for the toolbars. */
function fit(api: ExcalidrawImperativeAPI) {
  api.scrollToContent(api.getSceneElements(), { fitToViewport: true, viewportZoomFactor: 0.8, animate: false });
}

function stamp() {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, "0");
  return `sketch-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

function parseScene(scene: string): { elements: AnyElement[]; files: Record<string, unknown> } {
  try {
    const parsed = JSON.parse(scene) as { elements?: AnyElement[]; files?: Record<string, unknown> };
    return { elements: Array.isArray(parsed.elements) ? parsed.elements : [], files: parsed.files ?? {} };
  } catch {
    return { elements: [], files: {} };
  }
}

function blankRecord(preset: string): SketchRecord {
  const now = Date.now();
  const elements = layoutElements(preset);
  return {
    id: newId("sketch"),
    name: defaultName(isStoryboard(preset)),
    preset,
    createdAt: now,
    updatedAt: now,
    rev: hashElementsVersion(elements),
    count: 0,
    panels: elements.filter(isPanel).length,
    scene: JSON.stringify({ type: "excalidraw", version: 2, elements, files: {} }),
  };
}

/**
 * Pick the sketch to open: the one in progress, unless it was attached and not
 * touched since (then a fresh one; the old one stays in the library). Imports the
 * v1 single draft and any newer crash copy on the way.
 */
async function openInitial(): Promise<SketchRecord> {
  const store = sketchStore();
  const preset = readStore(PRESET_KEY) ?? "reel";
  const legacy = readStore(LEGACY_DRAFT_KEY);
  if (legacy) {
    const { elements } = parseScene(legacy);
    if (elements.some(isDrawn)) {
      const rec: SketchRecord = {
        ...blankRecord(preset),
        name: "Earlier draft",
        rev: hashElementsVersion(elements as Elements),
        count: elements.filter(isDrawn).length,
        panels: elements.filter(isPanel).length,
        scene: legacy,
      };
      await store.save(rec);
      writeStore(CURRENT_KEY, rec.id);
    }
    writeStore(LEGACY_DRAFT_KEY, null);
  }
  const mirrorRaw = readStore(MIRROR_KEY);
  if (mirrorRaw) {
    try {
      const mirror = JSON.parse(mirrorRaw) as SketchRecord;
      const saved = await store.get(mirror.id);
      if (!saved || saved.updatedAt < mirror.updatedAt) await store.save(mirror);
    } catch { /* unreadable crash copy */ }
    writeStore(MIRROR_KEY, null);
  }
  const currentId = readStore(CURRENT_KEY);
  const current = currentId ? await store.get(currentId) : undefined;
  if (current && current.attachedRev !== current.rev) return current;
  const fresh = blankRecord(preset);
  await store.save(fresh);
  writeStore(CURRENT_KEY, fresh.id);
  return fresh;
}

export default function SketchCanvas({ onCancel, onAttach }: {
  onCancel: () => void;
  onAttach: (result: SketchResult) => Promise<void> | void;
}) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [sketch, setSketch] = useState<SketchRecord | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasDrawing, setHasDrawing] = useState(false);
  const [panelCount, setPanelCount] = useState(0);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [save, setSave] = useState<SaveState>({ kind: "idle" });
  const [historyTick, setHistoryTick] = useState(0);
  const openRef = useRef<HTMLInputElement>(null);
  const saveTimer = useRef<number | null>(null);
  const sketchRef = useRef<SketchRecord | null>(null);
  const lastVersion = useRef<Pick<VersionRecord, "at" | "rev"> | undefined>(undefined);
  const pending = useRef<Promise<void>>(Promise.resolve());
  const dark = typeof document !== "undefined" && document.documentElement.classList.contains("dark");

  // Excalidraw accepts a promise for its first scene: load the library entry once.
  const [initialData] = useState(() => openInitial().then(async rec => {
    sketchRef.current = rec;
    setSketch(rec);
    const versions = await sketchStore().versions(rec.id).catch(() => []);
    lastVersion.current = versions[0];
    const { elements, files } = parseScene(rec.scene);
    return { elements, files, scrollToContent: true } as never;
  }).catch(err => {
    setSave({ kind: "error", message: err instanceof Error ? err.message : "Sketch library unavailable" });
    const rec = blankRecord(readStore(PRESET_KEY) ?? "reel");
    sketchRef.current = rec;
    setSketch(rec);
    return { elements: parseScene(rec.scene).elements, scrollToContent: true } as never;
  }));

  /** Serialize the live scene into the current record (no write). */
  const capture = useCallback((): SketchRecord | null => {
    const rec = sketchRef.current;
    if (!api || !rec) return rec;
    // After Excalidraw unmounts its scene is emptied. A real "delete everything"
    // still leaves deleted elements behind, so an empty scene over a non-empty
    // record means the canvas is gone: never save that over the drawing.
    if (api.getSceneElementsIncludingDeleted().length === 0 && (rec.count > 0 || rec.panels > 0)) return rec;
    const live = api.getSceneElements();
    const rev = hashElementsVersion(live);
    if (rev === rec.rev) return rec;
    const next: SketchRecord = {
      ...rec,
      rev,
      updatedAt: Date.now(),
      count: live.filter(isDrawn).length,
      panels: live.filter(isPanel).length,
      scene: serializeAsJSON(live, api.getAppState(), api.getFiles(), "local"),
    };
    sketchRef.current = next;
    return next;
  }, [api]);

  /** Write the current state now; queued so writes never overlap or reorder. */
  const flush = useCallback((reason?: VersionReason) => {
    if (saveTimer.current) { window.clearTimeout(saveTimer.current); saveTimer.current = null; }
    const job = pending.current.then(async () => {
      const before = sketchRef.current;
      const rec = capture();
      if (!rec) return;
      const store = sketchStore();
      try {
        if (rec !== before) {
          setSave({ kind: "saving" });
          await store.save(rec);
        }
        const now = Date.now();
        const snapReason = reason ?? (dueForCheckpoint(lastVersion.current, rec.rev, now) ? "auto" : null);
        if (snapReason) {
          const v = await store.snapshot(rec, snapReason, now);
          if (v) lastVersion.current = v;
          setHistoryTick(t => t + 1);
        }
        setSave({ kind: "saved", at: rec.updatedAt });
      } catch (err) {
        setSave({ kind: "error", message: err instanceof Error ? err.message : "Could not save" });
      }
    });
    pending.current = job.catch(() => undefined);
    return job;
  }, [capture]);

  // Snapshot the state the sketch was opened in, so a whole session can be undone.
  useEffect(() => {
    if (!api || !sketch) return;
    const id = window.setTimeout(() => {
      fit(api);
      void flush("opened");
    }, 50);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, sketch?.id]);

  // Save when the tab hides or the page goes away (phones kill background tabs).
  useEffect(() => {
    const onHide = () => {
      const rec = capture();
      if (rec && rec.scene.length < 2_000_000) writeStore(MIRROR_KEY, JSON.stringify(rec));
      void flush();
    };
    const onVisibility = () => { if (document.visibilityState === "hidden") onHide(); };
    window.addEventListener("pagehide", onHide);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", onHide);
      document.removeEventListener("visibilitychange", onVisibility);
      void flush();
    };
  }, [capture, flush]);

  const onChange = useCallback((elements: readonly SketchElement[]) => {
    setHasDrawing(elements.some(isDrawn));
    setPanelCount(elements.filter(isPanel).length);
    if (!api || !sketchRef.current) return;
    if (hashElementsVersion(elements as Elements) === sketchRef.current.rev) return; // view-only change
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => { void flush(); }, SAVE_DEBOUNCE_MS);
  }, [api, flush]);

  /** Replace the scene in one undoable step. */
  function replaceElements(elements: readonly AnyElement[]) {
    api?.updateScene({ elements: elements as Elements, captureUpdate: CaptureUpdateAction.IMMEDIATELY });
  }

  async function changeLayout(next: string) {
    if (!api || !sketchRef.current) return;
    writeStore(PRESET_KEY, next);
    await flush("before-layout");
    const live = api.getSceneElements();
    const kept = live.filter(el => {
      if (isGuide(el)) return false;
      // Empty panels are layout; panels with drawings in them stay where they are.
      if (isPanel(el)) return live.some(other => other.frameId === el.id && !other.isDeleted);
      return true;
    });
    const fresh = kept.some(isPanel) ? guideElements(next) : layoutElements(next);
    replaceElements([...fresh, ...kept]);
    const rec = sketchRef.current;
    // An untouched default name follows the layout ("Sketch ..." -> "Storyboard ...").
    const name = /^(Sketch|Storyboard) /.test(rec.name) ? rec.name.replace(/^(Sketch|Storyboard)/, isStoryboard(next) ? "Storyboard" : "Sketch") : rec.name;
    sketchRef.current = { ...rec, preset: next, name };
    setSketch(sketchRef.current);
    fit(api);
    void flush();
  }

  function addPanel() {
    if (!api || !sketchRef.current) return;
    const live = api.getSceneElements();
    const preset = SKETCH_FRAMES.find(p => p.id === sketchRef.current!.preset && p.panels)
      ?? SKETCH_FRAMES.find(p => p.id === "board-reel")!;
    const panels = live.filter(isPanel);
    const slot = nextPanelSlot(panels, { x: 0, y: 0, width: preset.width, height: preset.height });
    const panel = panelElement(preset.id, slot, String(panels.length + 1));
    const withPanel = [...live.filter(el => !isGuide(el)), panel];
    replaceElements(renumberPanels(withPanel) ?? withPanel);
    api.scrollToContent(panel, { fitToContent: false, animate: true });
  }

  async function startOver() {
    if (!api || !sketchRef.current) return;
    await flush("before-clear");
    replaceElements(layoutElements(sketchRef.current.preset));
    fit(api);
  }

  async function newSketch() {
    if (!api) return;
    await flush();
    const preset = sketchRef.current?.preset ?? readStore(PRESET_KEY) ?? "reel";
    const rec = blankRecord(preset);
    await openRecord(rec, true);
  }

  async function openRecord(rec: SketchRecord, save = false) {
    if (!api) return;
    await flush();
    const { elements, files } = parseScene(rec.scene);
    // A different sketch gets its own undo history.
    api.resetScene();
    api.updateScene({ elements: restoreElements(elements as never, null) as Elements, captureUpdate: CaptureUpdateAction.NEVER });
    const binary = Object.values(files);
    if (binary.length) api.addFiles(binary as never);
    sketchRef.current = { ...rec, rev: hashElementsVersion(api.getSceneElements()) };
    if (save) await sketchStore().save(sketchRef.current).catch(() => undefined);
    lastVersion.current = (await sketchStore().versions(rec.id).catch(() => []))[0];
    writeStore(CURRENT_KEY, rec.id);
    setSketch(sketchRef.current);
    setHistoryTick(t => t + 1);
    setError(null);
  }

  async function restoreVersion(version: VersionRecord) {
    if (!api) return;
    await flush("before-restore");
    const { elements, files } = parseScene(version.scene);
    const binary = Object.values(files);
    if (binary.length) api.addFiles(binary as never);
    // Undoable: Ctrl+Z goes back to what was there before the restore.
    replaceElements(restoreElements(elements as never, null));
    fit(api);
    void flush();
  }

  function rename(name: string) {
    if (!sketchRef.current) return;
    sketchRef.current = { ...sketchRef.current, name: name || sketchRef.current.name };
    setSketch(sketchRef.current);
    void sketchStore().save(sketchRef.current).then(() => setHistoryTick(t => t + 1)).catch(() => undefined);
  }

  async function openFile(file: File) {
    if (!api) return;
    try {
      const scene = await loadFromBlob(file, null, null);
      await flush("before-open-file");
      if (scene.files) api.addFiles(Object.values(scene.files));
      replaceElements(scene.elements as Elements);
      fit(api);
    } catch {
      setError("That file has no editable sketch in it. Use a sketch PNG or .excalidraw.json from a task.");
    }
  }

  async function attach() {
    if (!api || busy || !sketchRef.current) return;
    let elements = api.getSceneElements();
    if (!elements.some(isDrawn)) return;
    setBusy(true);
    setError(null);
    try {
      const renumbered = renumberPanels(elements);
      if (renumbered) {
        replaceElements(renumbered);
        elements = api.getSceneElements();
      }
      const appState = api.getAppState();
      const files = api.getFiles();
      const name = stamp();
      const raw = await exportToBlob({
        elements,
        files,
        mimeType: "image/png",
        exportPadding: 24,
        // exportToBlob ignores appState.exportScale; 2x keeps handwriting legible.
        getDimensions: (width: number, height: number) => ({ width: width * 2, height: height * 2, scale: 2 }),
        appState: {
          ...appState,
          exportBackground: true,
          exportWithDarkMode: false,
          viewBackgroundColor: "#ffffff",
          frameRendering: { enabled: true, name: true, outline: true, clip: true },
        },
      });
      const json = serializeAsJSON(elements, appState, files, "local");
      const png = insertPngText(new Uint8Array(await raw.arrayBuffer()), EXCALIDRAW_PNG_KEYWORD, asciiJson(json));
      const note = sketchNote(name, summarizeSketch(elements as readonly SketchElement[]));
      // Keep it: the library entry and an "Attached" snapshot let it be reopened later.
      await flush("attached");
      const attached = sketchRef.current;
      await onAttach({
        note,
        files: [
          new File([png], `${name}.png`, { type: "image/png" }),
          new File([json], `${name}.excalidraw.json`, { type: "application/json" }),
        ],
      });
      if (attached) {
        const marked = { ...attached, attachedAt: Date.now(), attachedRev: attached.rev };
        if (sketchRef.current?.id === marked.id && sketchRef.current.rev === marked.rev) sketchRef.current = marked;
        await sketchStore().save(marked).catch(() => undefined);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export the sketch");
      setBusy(false);
    }
  }

  async function close() {
    await flush().catch(() => undefined);
    onCancel();
  }

  const storyboard = panelCount > 0 || isStoryboard(sketch?.preset ?? "");
  const button = "inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
  const saveText = save.kind === "saving" ? "Saving…"
    : save.kind === "saved" ? `Saved ${new Date(save.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`
    : save.kind === "error" ? "Not saved" : "";
  return (
    <div className="flex h-full flex-col bg-background" data-testid="automax-sketch">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5 sm:gap-2">
        <button type="button" onClick={() => void close()} aria-label="Close sketch" className={cn(button, "px-2 text-muted-foreground hover:bg-accent")}>
          <X className="size-4" aria-hidden />
        </button>
        <select
          aria-label="Layout"
          value={sketch?.preset ?? "reel"}
          onChange={e => void changeLayout(e.target.value)}
          className="h-9 min-w-0 max-w-36 rounded-md border border-border bg-background px-2 text-sm"
        >
          {SKETCH_FRAMES.map(p => <option key={p.id} value={p.id}>{p.panels ? `${p.label} ×${p.panels.cols * p.panels.rows}` : p.label}</option>)}
        </select>
        {storyboard ? (
          <button type="button" onClick={addPanel} aria-label="Add panel" title="Add a storyboard panel" data-testid="automax-sketch-add-panel"
            className={cn(button, "text-muted-foreground hover:bg-accent")}>
            <Plus className="size-4" aria-hidden /><span className="max-sm:sr-only">Panel</span>
          </button>
        ) : null}
        <button type="button" onClick={() => { if (!historyOpen) void flush("auto"); setHistoryOpen(o => !o); }} aria-label="History" aria-pressed={historyOpen} title="Sketches and saved versions"
          data-testid="automax-sketch-history"
          className={cn(button, "text-muted-foreground hover:bg-accent", historyOpen && "bg-accent text-foreground")}>
          <History className="size-4" aria-hidden /><span className="max-sm:sr-only">History</span>
        </button>
        <button type="button" onClick={() => openRef.current?.click()} aria-label="Open a sketch file" title="Open a sketch PNG or .excalidraw.json to edit" className={cn(button, "text-muted-foreground hover:bg-accent max-sm:hidden")}>
          <FolderOpen className="size-4" aria-hidden /><span>Open</span>
        </button>
        <button type="button" onClick={() => void startOver()} aria-label="Clear" title="Clear the canvas (undo with Ctrl+Z, or restore from History)" className={cn(button, "text-muted-foreground hover:bg-accent")}>
          <RotateCcw className="size-4" aria-hidden /><span className="max-sm:sr-only">Clear</span>
        </button>
        <input ref={openRef} type="file" accept=".png,.excalidraw,.json,image/png,application/json" className="hidden"
          onChange={e => { const f = e.target.files?.[0]; if (f) void openFile(f); e.target.value = ""; }} />
        <div className="ml-auto flex min-w-0 items-center gap-2">
          {error ? <span role="alert" className="max-w-48 truncate text-xs text-destructive" title={error}>{error}</span>
            : saveText ? (
              <span className={cn("truncate text-xs max-sm:hidden", save.kind === "error" ? "text-destructive" : "text-muted-foreground")}
                title={save.kind === "error" ? save.message : sketch?.name} data-testid="automax-sketch-save">
                {saveText}
              </span>
            ) : null}
          <button type="button" onClick={() => void attach()} disabled={!hasDrawing || busy} data-testid="automax-sketch-attach"
            className={cn(button, "bg-primary px-3 font-medium text-primary-foreground hover:bg-primary/90")}>
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : <Send className="size-4" aria-hidden />}
            Attach
          </button>
        </div>
      </div>
      <div className="relative min-h-0 flex-1">
        <Excalidraw
          excalidrawAPI={setApi}
          initialData={initialData}
          onChange={elements => onChange(elements as readonly SketchElement[])}
          theme={dark ? "dark" : "light"}
          // The pad is a full-screen modal: Ctrl+Z / Ctrl+Shift+Z should work right
          // after pressing Clear or Restore, while focus is still on our buttons.
          handleKeyboardGlobally
          UIOptions={{
            canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false, toggleTheme: false },
          }}
        />
        {historyOpen && sketch ? (
          <SketchHistory
            current={sketch}
            refresh={historyTick}
            onClose={() => setHistoryOpen(false)}
            onRename={rename}
            onRestore={v => void restoreVersion(v)}
            onOpen={rec => { void openRecord(rec); }}
            onNew={() => void newSketch()}
            onOpenFile={() => openRef.current?.click()}
          />
        ) : null}
      </div>
    </div>
  );
}
