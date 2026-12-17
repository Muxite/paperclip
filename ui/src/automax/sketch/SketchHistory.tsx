// automax patch: side panel over the sketch pad. Top: this sketch's name and its
// saved versions (restore any of them; the restore itself can be undone). Below:
// the other sketches in the library, newest first, to pick up where you left off.
import { useEffect, useState } from "react";
import { FilePlus2, FolderOpen, History, Paperclip, RotateCcw, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { REASON_LABEL, type SketchRecord, type VersionRecord, sketchStore } from "./store";

export function ago(at: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - at) / 1000));
  if (s < 45) return "now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h}h`;
  return `${Math.round(h / 24)}d`;
}

function clock(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function counts(x: { count: number; panels: number }) {
  return [`${x.count} shape${x.count === 1 ? "" : "s"}`, x.panels ? `${x.panels} panel${x.panels === 1 ? "" : "s"}` : null]
    .filter(Boolean).join(" · ");
}

export function SketchHistory({ current, refresh, onClose, onRename, onRestore, onOpen, onNew, onOpenFile }: {
  current: SketchRecord;
  /** Bumped by the canvas whenever something was saved, to reload the lists. */
  refresh: number;
  onClose: () => void;
  onRename: (name: string) => void;
  onRestore: (version: VersionRecord) => void;
  onOpen: (sketch: SketchRecord) => void;
  onNew: () => void;
  onOpenFile: () => void;
}) {
  const [versions, setVersions] = useState<VersionRecord[] | null>(null);
  const [sketches, setSketches] = useState<SketchRecord[] | null>(null);
  const [name, setName] = useState(current.name);

  useEffect(() => setName(current.name), [current.id, current.name]);
  useEffect(() => {
    let live = true;
    const store = sketchStore();
    void Promise.all([store.versions(current.id), store.list()]).then(([v, s]) => {
      if (!live) return;
      setVersions(v);
      setSketches(s.filter(x => x.id !== current.id));
    }).catch(() => { if (live) { setVersions([]); setSketches([]); } });
    return () => { live = false; };
  }, [current.id, refresh]);

  const row = "flex w-full items-center gap-2 rounded px-1.5 py-1 text-left text-xs hover:bg-accent";
  return (
    <aside
      className="absolute inset-y-0 right-0 z-[5] flex w-[min(22rem,92vw)] flex-col border-l border-border bg-background/95 shadow-xl backdrop-blur"
      aria-label="Sketch history"
      data-testid="automax-sketch-history-panel"
    >
      <div className="flex items-center gap-1 border-b border-border p-1.5">
        <input
          aria-label="Sketch name"
          value={name}
          onChange={e => setName(e.target.value)}
          onBlur={() => { if (name.trim() && name.trim() !== current.name) onRename(name.trim()); }}
          onKeyDown={e => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }}
          className="h-8 min-w-0 flex-1 rounded border border-border bg-background px-2 text-sm font-medium"
        />
        <button type="button" onClick={onClose} aria-label="Close history" className="grid size-8 place-items-center rounded text-muted-foreground hover:bg-accent">
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        <h3 className="flex items-center gap-1 px-1.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <History className="size-3.5" aria-hidden /> Versions
          <span className="ml-auto font-normal normal-case tracking-normal">Ctrl+Z undoes a restore</span>
        </h3>
        {versions === null ? <p className="px-1.5 text-xs text-muted-foreground">Loading…</p>
          : versions.length === 0 ? <p className="px-1.5 text-xs text-muted-foreground">No saved versions yet. One is kept every minute while you draw.</p>
          : (
            <ul className="space-y-px" data-testid="automax-sketch-versions">
              {versions.map(v => (
                <li key={v.id}>
                  <button type="button" className={row} onClick={() => onRestore(v)} title="Restore this version">
                    <span className="w-16 shrink-0 whitespace-nowrap tabular-nums text-muted-foreground">{clock(v.at)}</span>
                    <span className={cn("shrink-0 rounded px-1 text-[10px] font-semibold",
                      v.reason === "attached" ? "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                        : v.reason === "auto" ? "bg-muted text-muted-foreground"
                        : "bg-amber-500/15 text-amber-700 dark:text-amber-300")}>
                      {REASON_LABEL[v.reason]}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{counts(v)}</span>
                    <RotateCcw className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  </button>
                </li>
              ))}
            </ul>
          )}
        <h3 className="mt-3 flex items-center gap-1 px-1.5 pb-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">
          <FolderOpen className="size-3.5" aria-hidden /> Sketches
        </h3>
        <div className="mb-1 flex gap-1 px-1">
          <button type="button" onClick={onNew} className="inline-flex h-7 items-center gap-1 rounded border border-border px-2 text-xs hover:bg-accent" data-testid="automax-sketch-new">
            <FilePlus2 className="size-3.5" aria-hidden /> New sketch
          </button>
          <button type="button" onClick={onOpenFile} className="inline-flex h-7 items-center gap-1 rounded border border-border px-2 text-xs hover:bg-accent">
            <FolderOpen className="size-3.5" aria-hidden /> Open file
          </button>
        </div>
        {sketches === null ? null : sketches.length === 0
          ? <p className="px-1.5 text-xs text-muted-foreground">Sketches you make stay here, attached or not.</p>
          : (
            <ul className="space-y-px" data-testid="automax-sketch-library">
              {sketches.map(s => (
                <li key={s.id}>
                  <button type="button" className={row} onClick={() => onOpen(s)} title="Open this sketch">
                    <span className="min-w-0 flex-1 truncate font-medium">{s.name}</span>
                    {s.attachedAt ? <Paperclip className="size-3 shrink-0 text-emerald-600" aria-label="attached" /> : null}
                    <span className="shrink-0 text-muted-foreground">{counts(s)}</span>
                    <span className="w-8 shrink-0 text-right tabular-nums text-muted-foreground">{ago(s.updatedAt)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
      </div>
    </aside>
  );
}
