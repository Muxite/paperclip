import { useState, type HTMLAttributes } from "react";
import { cn } from "@/lib/utils";
import { automaxPatch } from "./runner";

/**
 * Filter bar that folds to one row on phones: a "Filters (n)" toggle plus any
 * child marked data-ax-keep (e.g. Export, New). Desktop shows everything as before.
 */
export function AxFilterFold({ count, className, children, ...rest }: HTMLAttributes<HTMLDivElement> & { count: number }) {
  const [open, setOpen] = useState(false);
  if (!automaxPatch()) return <div {...rest} className={className}>{children}</div>;
  return (
    <div {...rest} className={cn(className, "ax-fold")} data-ax-open={open || undefined}>
      <button type="button" className="ax-fold-btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span aria-hidden>⧩</span> Filters
        {count > 0 ? <span className="ax-fold-n">{count}</span> : null}
        <span aria-hidden className="ax-fold-caret">{open ? "▴" : "▾"}</span>
      </button>
      {children}
    </div>
  );
}

export function countActive(values: Array<unknown>, empty: unknown = undefined): number {
  return values.filter((v) => v !== empty && v !== "" && v != null && v !== false).length;
}
