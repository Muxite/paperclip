// automax patch: precise compact ages and a "stale" marker for work that says it is moving but is not.
//   45m · 3h · 14h · 1d4h · 2d6h · 3w2d · 4mo1w   (tabular nums, exact time in the tooltip)
import { automaxPatch } from "./patch";

const M = 60, H = 3600, D = 86400, W = 7 * D, MO = 30 * D;

export function preciseAge(date: Date | string | number | null | undefined): string {
  if (date == null || date === "") return "";
  const s = Math.max(0, (Date.now() - new Date(date).getTime()) / 1000);
  if (!Number.isFinite(s)) return "";
  if (s < M) return "now";
  if (s < H) return `${Math.floor(s / M)}m`;
  if (s < D) return `${Math.floor(s / H)}h`;
  const two = (big: number, bigU: string, small: number, smallU: string) => {
    const a = Math.floor(s / big), b = Math.floor((s - a * big) / small);
    return b ? `${a}${bigU}${b}${smallU}` : `${a}${bigU}`;
  };
  if (s < W) return two(D, "d", H, "h");
  if (s < MO * 2) return two(W, "w", D, "d");
  return two(MO, "mo", W, "w");
}

/** Upstream-shaped "… ago" string, but precise. */
export function preciseAgo(date: Date | string): string {
  const age = preciseAge(date);
  return age === "now" ? "just now" : `${age} ago`;
}

export function exactTime(date: Date | string | number | null | undefined): string {
  if (date == null || date === "") return "";
  const d = new Date(date);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Hours of silence before work in this status reads as stale: [amber, red]. */
const STALE_HOURS: Record<string, [number, number]> = {
  running: [1, 6],
  queued: [1, 6],
  in_progress: [6, 24],
  in_review: [12, 48],
  todo: [72, 24 * 7],
};

export type Stale = { level: "amber" | "red"; age: string; status: string };

export function staleness(status: string | null | undefined, lastActivity: Date | string | number | null | undefined): Stale | null {
  if (!status || lastActivity == null) return null;
  const limits = STALE_HOURS[status];
  if (!limits) return null;
  const hours = (Date.now() - new Date(lastActivity).getTime()) / 3_600_000;
  if (!Number.isFinite(hours) || hours < limits[0]) return null;
  return { level: hours >= limits[1] ? "red" : "amber", age: preciseAge(lastActivity), status };
}

export function StaleChip({ status, lastActivity }: { status: string | null | undefined; lastActivity: Date | string | number | null | undefined }) {
  if (!automaxPatch()) return null;
  const stale = staleness(status, lastActivity);
  if (!stale) return null;
  return <span className={`ax-stale ax-stale-${stale.level}`} data-automax="stale"
    title={`Says ${stale.status.replace(/_/g, " ")}, but nothing has happened for ${stale.age} (last ${exactTime(lastActivity)})`}>
    ⏳{stale.age}
  </span>;
}

/** The row's age, turned into an amber/red ⏳ chip when the work is stale (never both). */
export function AgeOrStale({ when, status, lastActivity, className }: { when: Date | string | number | null | undefined; status?: string | null; lastActivity?: Date | string | number | null; className?: string }) {
  const stale = automaxPatch() ? staleness(status, lastActivity ?? when) : null;
  if (stale) return <StaleChip status={status} lastActivity={lastActivity ?? when} />;
  return <span className={className} title={exactTime(when)}>{preciseAge(when)}</span>;
}
