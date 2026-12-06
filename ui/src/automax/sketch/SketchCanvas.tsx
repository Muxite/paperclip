// automax patch: full-screen sketch pad (Excalidraw, MIT) for telling an agent what
// you mean with a drawing. Loaded lazily from SketchDialog so the composer never
// pays for the canvas bundle until someone opens it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Excalidraw,
  convertToExcalidrawElements,
  exportToBlob,
  loadFromBlob,
  serializeAsJSON,
} from "@excalidraw/excalidraw";
import type { ExcalidrawImperativeAPI } from "@excalidraw/excalidraw/types";
import "@excalidraw/excalidraw/index.css";
import { FolderOpen, Loader2, RotateCcw, Send, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { EXCALIDRAW_PNG_KEYWORD, asciiJson, insertPngText } from "./pngText";
import { FRAME_MARK, SKETCH_FRAMES, sketchNote, summarizeSketch, type SketchElement } from "./summary";

// Fonts are served from our own ui-dist (tailnet only); CDN is only a fallback.
(window as { EXCALIDRAW_ASSET_PATH?: string }).EXCALIDRAW_ASSET_PATH = "/excalidraw-assets/";

const DRAFT_KEY = "automax.sketch.draft.v1";
const PRESET_KEY = "automax.sketch.frame.v1";

export interface SketchResult {
  files: File[];
  note: string;
}

type Scene = Parameters<NonNullable<ExcalidrawImperativeAPI["updateScene"]>>[0];
type Elements = NonNullable<Scene["elements"]>;

function readStore(key: string): string | null {
  try { return window.localStorage.getItem(key); } catch { return null; }
}
function writeStore(key: string, value: string | null) {
  try {
    if (value === null) window.localStorage.removeItem(key);
    else window.localStorage.setItem(key, value);
  } catch { /* private mode: drafts are a convenience only */ }
}

function frameElements(presetId: string): Elements {
  const preset = SKETCH_FRAMES.find(p => p.id === presetId);
  if (!preset || preset.width === 0) return [];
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

function isFrameEl(el: { customData?: Record<string, unknown> }) {
  return el.customData?.[FRAME_MARK] !== undefined;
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

export default function SketchCanvas({ onCancel, onAttach }: {
  onCancel: () => void;
  onAttach: (result: SketchResult) => Promise<void> | void;
}) {
  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [preset, setPreset] = useState(() => readStore(PRESET_KEY) ?? "reel");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hasDrawing, setHasDrawing] = useState(false);
  const openRef = useRef<HTMLInputElement>(null);
  const saveTimer = useRef<number | null>(null);
  const dark = typeof document !== "undefined" && document.documentElement.classList.contains("dark");

  const initialData = useMemo(() => {
    const draft = readStore(DRAFT_KEY);
    if (draft) {
      try {
        const parsed = JSON.parse(draft) as { elements?: unknown[]; files?: Record<string, unknown> };
        if (Array.isArray(parsed.elements) && parsed.elements.length > 0) {
          return { elements: parsed.elements, files: parsed.files ?? {}, scrollToContent: true } as never;
        }
      } catch { /* bad draft: start fresh */ }
    }
    return { elements: frameElements(readStore(PRESET_KEY) ?? "reel"), scrollToContent: true } as never;
  }, []);

  useEffect(() => () => { if (saveTimer.current) window.clearTimeout(saveTimer.current); }, []);
  // Zoom so the whole frame shows on open, phone or desktop.
  useEffect(() => {
    if (!api) return;
    const id = window.setTimeout(() => fit(api), 50);
    return () => window.clearTimeout(id);
  }, [api]);

  const onChange = useCallback((elements: readonly SketchElement[]) => {
    setHasDrawing(elements.some(el => !el.isDeleted && !isFrameEl(el)));
    if (!api) return;
    if (saveTimer.current) window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => {
      const live = api.getSceneElements();
      writeStore(DRAFT_KEY, live.some(el => !isFrameEl(el))
        ? serializeAsJSON(live, api.getAppState(), api.getFiles(), "local")
        : null);
    }, 400);
  }, [api]);

  function changeFrame(next: string) {
    setPreset(next);
    writeStore(PRESET_KEY, next);
    if (!api) return;
    const kept = api.getSceneElements().filter(el => !isFrameEl(el));
    api.updateScene({ elements: [...frameElements(next), ...kept] as Elements });
    fit(api);
  }

  function startOver() {
    if (!api) return;
    api.resetScene();
    api.updateScene({ elements: frameElements(preset) });
    fit(api);
    writeStore(DRAFT_KEY, null);
  }

  async function openFile(file: File) {
    if (!api) return;
    try {
      const scene = await loadFromBlob(file, null, null);
      api.updateScene({ elements: scene.elements as Elements, appState: { ...scene.appState, collaborators: new Map() } as Scene["appState"] });
      if (scene.files) api.addFiles(Object.values(scene.files));
      fit(api);
    } catch {
      setError("That file has no editable sketch in it. Use a sketch PNG or .excalidraw.json from a task.");
    }
  }

  async function attach() {
    if (!api || busy) return;
    const elements = api.getSceneElements();
    if (!elements.some(el => !isFrameEl(el))) return;
    setBusy(true);
    setError(null);
    try {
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
        appState: { ...appState, exportBackground: true, exportWithDarkMode: false, viewBackgroundColor: "#ffffff" },
      });
      const json = serializeAsJSON(elements, appState, files, "local");
      const png = insertPngText(new Uint8Array(await raw.arrayBuffer()), EXCALIDRAW_PNG_KEYWORD, asciiJson(json));
      const note = sketchNote(name, summarizeSketch(elements as readonly SketchElement[]));
      await onAttach({
        note,
        files: [
          new File([png], `${name}.png`, { type: "image/png" }),
          new File([json], `${name}.excalidraw.json`, { type: "application/json" }),
        ],
      });
      writeStore(DRAFT_KEY, null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not export the sketch");
      setBusy(false);
    }
  }

  const button = "inline-flex h-9 items-center gap-1.5 rounded-md px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";
  return (
    <div className="flex h-full flex-col bg-background" data-testid="automax-sketch">
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1.5 sm:gap-2">
        <button type="button" onClick={onCancel} aria-label="Close sketch" className={cn(button, "px-2 text-muted-foreground hover:bg-accent")}>
          <X className="size-4" aria-hidden />
        </button>
        <select
          aria-label="Frame"
          value={preset}
          onChange={e => changeFrame(e.target.value)}
          className="h-9 min-w-0 rounded-md border border-border bg-background px-2 text-sm"
        >
          {SKETCH_FRAMES.map(p => <option key={p.id} value={p.id}>{p.label}</option>)}
        </select>
        <button type="button" onClick={() => openRef.current?.click()} aria-label="Open a sketch" title="Open a sketch PNG or .excalidraw.json to edit" className={cn(button, "text-muted-foreground hover:bg-accent")}>
          <FolderOpen className="size-4" aria-hidden /><span className="max-sm:sr-only">Open</span>
        </button>
        <button type="button" onClick={startOver} aria-label="Start over" className={cn(button, "text-muted-foreground hover:bg-accent")}>
          <RotateCcw className="size-4" aria-hidden /><span className="max-sm:sr-only">Clear</span>
        </button>
        <input ref={openRef} type="file" accept=".png,.excalidraw,.json,image/png,application/json" className="hidden"
          onChange={e => { const f = e.target.files?.[0]; if (f) void openFile(f); e.target.value = ""; }} />
        <div className="ml-auto flex items-center gap-2">
          {error ? <span role="alert" className="max-w-48 truncate text-xs text-destructive" title={error}>{error}</span> : null}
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
          UIOptions={{
            canvasActions: { loadScene: false, saveToActiveFile: false, export: false, saveAsImage: false, toggleTheme: false },
          }}
        />
      </div>
    </div>
  );
}
