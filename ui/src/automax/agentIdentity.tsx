// automax patch: tell agents apart at a glance. Every agent name gets a stable colour
// (hashed from the name) and its driver's logo (Claude Code, Codex, agy...), so a
// phone shows who is talking without a tap. Model ids shrink to a short tag.
import type { CSSProperties } from "react";
import { AdapterMark } from "@/components/AdapterMark";
import { cn } from "@/lib/utils";
import { nameHue } from "./title";

/** "claude-haiku-4-5-20251001" -> "haiku 4.5", "openai/gpt-5.1-codex" -> "gpt-5.1-codex". */
export function shortModel(model: string | null | undefined): string {
  if (!model) return "";
  let name = model.split("/").pop()!.replace(/[-@]\d{8}$/, "").replace(/:[a-z]+$/, "");
  name = name.replace(/^claude-/, "").replace(/^models\//, "");
  const family = /^(opus|sonnet|haiku|fable)-(\d+)(?:-(\d+))?$/.exec(name);
  if (family) return `${family[1]} ${family[2]}${family[3] ? `.${family[3]}` : ""}`;
  return name;
}

export function agentColorStyle(name: string): CSSProperties {
  const hue = nameHue(name);
  // Text colour comes from dense.css by theme (light text on dark, dark text on light).
  return { ["--ax-hue" as string]: String(hue), backgroundColor: `hsl(${hue} 70% 45% / 0.2)`, borderColor: `hsl(${hue} 70% 50% / 0.55)` } as CSSProperties;
}

/** Coloured name pill with the driver logo in front. */
export function AgentNameChip({ name, adapterType, className }: { name: string; adapterType?: string | null; className?: string }) {
  return (
    <span data-automax="agent-chip" style={agentColorStyle(name)}
      className={cn("inline-flex min-w-0 items-center gap-1 rounded border px-1 font-semibold leading-tight", className)}>
      {adapterType ? <AdapterMark type={adapterType} className="size-3 shrink-0" /> : null}
      <span className="min-w-0 break-all">{name}</span>
    </span>
  );
}
