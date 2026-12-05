// automax patch: choose an agent's body shape and colour palette on its settings page.
import { AGENT_PALETTE_IDS, AGENT_SHAPES, appearanceForPalette, type AgentAppearance, type AgentPaletteId, type AgentShape } from "@paperclipai/shared";
import { CAP_V1_COLORS } from "@paperclipai/shared/cliplab/palette-tokens";
import { AUTOMAX_COLORS } from "@paperclipai/shared/automax-appearance";
import { AgentAvatar } from "@/components/AgentAvatar";
import { cn } from "@/lib/utils";

const SHAPE_LABELS: Record<AgentShape, string> = { cap: "Cap", capsule: "Capsule", sphere: "Sphere" };
const COLORS: Record<string, { a: string; b: string }> = { ...CAP_V1_COLORS, ...AUTOMAX_COLORS };

export function paletteLabel(id: string) {
  return id.split("-").map(word => word[0]!.toUpperCase() + word.slice(1)).join(" ");
}

/** Keeps fields we don't edit (an uploaded image) when changing shape or palette. */
export function withLook(current: AgentAppearance, look: { paletteId?: AgentPaletteId; shape?: AgentShape }): AgentAppearance {
  const { shape: _shape, ...rest } = current;
  const next = appearanceForPalette(look.paletteId ?? current.paletteId, look.shape ?? current.shape ?? "cap");
  return { ...rest, ...next };
}

export function AppearancePicker({ value, onChange, name, disabled }: {
  value: AgentAppearance;
  onChange: (next: AgentAppearance) => void;
  name?: string;
  disabled?: boolean;
}) {
  const shape = value.shape ?? "cap";
  return (
    <div className="space-y-3" data-automax="appearance-picker">
      <div role="radiogroup" aria-label="Shape" className="flex flex-wrap gap-2">
        {AGENT_SHAPES.map(option => (
          <button key={option} type="button" role="radio" aria-checked={shape === option} disabled={disabled}
            onClick={() => onChange(withLook(value, { shape: option }))}
            className={cn("flex flex-col items-center gap-1 rounded-lg border px-3 py-2 text-xs disabled:opacity-50",
              shape === option ? "border-foreground/40 bg-accent font-medium" : "border-border text-muted-foreground hover:bg-accent/40")}>
            <AgentAvatar appearance={withLook(value, { shape: option })} size={48} name={name} />
            {SHAPE_LABELS[option]}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label="Colors" className="flex flex-wrap gap-1.5">
        {AGENT_PALETTE_IDS.map(id => {
          const colors = COLORS[id];
          return (
            <button key={id} type="button" role="radio" aria-checked={value.paletteId === id} aria-label={paletteLabel(id)} title={paletteLabel(id)}
              disabled={disabled} onClick={() => onChange(withLook(value, { paletteId: id }))}
              className={cn("size-7 rounded-full border-2 transition-transform hover:scale-110 disabled:opacity-50",
                value.paletteId === id ? "border-foreground" : "border-transparent")}
              style={{ background: colors ? `linear-gradient(20deg, ${colors.a}, ${colors.b})` : undefined }} />
          );
        })}
      </div>
      {value.customAvatarAssetId ? <p className="text-xs text-muted-foreground">An uploaded photo is set, so it shows instead of the character.</p> : null}
    </div>
  );
}
