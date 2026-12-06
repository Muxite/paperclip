// automax patch: entry point the composer imports. Only this tiny file is in the
// composer bundle; the Excalidraw canvas loads on first open.
import { Suspense, lazy, useEffect } from "react";
import { createPortal } from "react-dom";
import { Loader2 } from "lucide-react";
import type { SketchResult } from "./SketchCanvas";

export type { SketchResult };

const SketchCanvas = lazy(() => import("./SketchCanvas"));

export function SketchDialog({ open, onClose, onAttach }: {
  open: boolean;
  onClose: () => void;
  onAttach: (result: SketchResult) => Promise<void> | void;
}) {
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [open]);
  if (!open || typeof document === "undefined") return null;
  // A plain portal, not the Radix dialog: Radix's focus trap and outside-pointer
  // guard fight Excalidraw's own popovers and touch handling.
  return createPortal(
    <div role="dialog" aria-modal="true" aria-label="Sketch" className="fixed inset-0 z-[1000] h-dvh w-screen bg-background">
      <Suspense fallback={<div className="grid h-full place-items-center text-muted-foreground"><Loader2 className="size-5 animate-spin" aria-label="Loading sketch pad" /></div>}>
        <SketchCanvas
          onCancel={onClose}
          onAttach={async (result) => { await onAttach(result); onClose(); }}
        />
      </Suspense>
    </div>,
    document.body,
  );
}
