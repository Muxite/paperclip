// automax patch: text size + font switch in every page header.
import { Type } from "lucide-react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { DENSITY_LABELS, DENSITY_ORDER, setDensity, setFont, useDensity, type FontChoice } from "./density";
import { automaxPatch } from "./runner";

const FONTS: { value: FontChoice; label: string }[] = [
  { value: "condensed", label: "Condensed" },
  { value: "inter", label: "Inter" },
];

export function DensityButton() {
  const { density, font } = useDensity();
  if (!automaxPatch()) return null;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label="Text size" title="Text size" data-automax="density-button"
          className="ax-density-btn flex h-7 shrink-0 items-center gap-0.5 rounded-md border border-border bg-amber-500/15 px-1.5 text-xs font-bold text-amber-300 outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Type className="size-3.5" aria-hidden />{DENSITY_LABELS[density]}
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-56 space-y-2 p-2">
        <div className="text-xs font-semibold text-muted-foreground">Text size</div>
        <div className="grid grid-cols-4 gap-1" role="radiogroup" aria-label="Text size">
          {DENSITY_ORDER.map(level => (
            <button key={level} type="button" role="radio" aria-checked={density === level} onClick={() => setDensity(level)}
              className={cn("rounded border px-1 py-1 text-sm font-bold", density === level ? "border-amber-400 bg-amber-500 text-black" : "border-border hover:bg-accent")}>
              {DENSITY_LABELS[level]}
            </button>
          ))}
        </div>
        <div className="text-xs font-semibold text-muted-foreground">Font</div>
        <div className="grid grid-cols-2 gap-1" role="radiogroup" aria-label="Font">
          {FONTS.map(option => (
            <button key={option.value} type="button" role="radio" aria-checked={font === option.value} onClick={() => setFont(option.value)}
              className={cn("rounded border px-1 py-1 text-sm font-bold", font === option.value ? "border-amber-400 bg-amber-500 text-black" : "border-border hover:bg-accent")}>
              {option.label}
            </button>
          ))}
        </div>
        <p className="text-xs text-muted-foreground">L is Paperclip's normal size. Saved on this device.</p>
      </PopoverContent>
    </Popover>
  );
}
