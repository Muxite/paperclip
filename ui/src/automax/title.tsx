// automax patch: show task titles important-part first. Agents write titles like
// "[board-four-looks] carousel elegant: why ... (due none)": the slug becomes a small
// coloured chip and "(due none)" is dropped, so a phone shows the words that matter.
import type { CSSProperties } from "react";
import { automaxPatch } from "./runner";

const DUE_NONE = /\s*\(due[:\s]*(?:none|n\/a|-)\)/gi;
// A slug at the start, or right after a short lead-in such as 'Review “'.
const SLUG = /^(.{0,12}?)\[([^\]\n]{1,48})\]\s*/;

export function splitTitle(title: string | null | undefined): { lead: string; slug: string | null; text: string } {
  let text = (title ?? "").replace(DUE_NONE, "");
  const match = SLUG.exec(text);
  const slug = match ? match[2]!.trim() : null;
  const lead = match ? match[1]! : "";
  if (match) text = text.slice(match[0].length);
  return { lead, slug, text: text.trim() || (title ?? "") };
}

/** Plain-text form for places that cannot hold a chip (breadcrumbs, quoted text). */
export function plainTitle(title: string | null | undefined): string {
  if (!automaxPatch()) return title ?? "";
  const { lead, slug, text } = splitTitle(title);
  return slug ? `${lead}${text} · ${slug}` : text;
}

/** Stable hue (0-359) for a name: same agent or slug, same colour everywhere. */
export function nameHue(name: string): number {
  let hash = 2166136261;
  for (const char of name.toLowerCase()) hash = Math.imul(hash ^ char.charCodeAt(0), 16777619);
  return Math.abs(hash) % 360;
}

export function chipStyle(name: string): CSSProperties {
  const hue = nameHue(name);
  return { "--ax-chip-bg": `hsl(${hue} 70% 38%)`, "--ax-chip-fg": "#fff" } as CSSProperties;
}

export function SlugChip({ slug }: { slug: string }) {
  return <span className="ax-slug-chip" style={chipStyle(slug)} data-automax="slug-chip">{slug}</span>;
}

/** The title with its slug as a chip. Upstream text when the patch is off. */
export function AxTitle({ title }: { title: string | null | undefined }) {
  if (!automaxPatch()) return <>{title}</>;
  const { lead, slug, text } = splitTitle(title);
  return <>{lead}{slug ? <SlugChip slug={slug} /> : null}{text}</>;
}
