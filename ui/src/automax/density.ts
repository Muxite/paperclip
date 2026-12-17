// automax patch: phone density. Muk reads Paperclip on a phone and wants it packed:
// smaller type, condensed font, titles that wrap instead of cutting off. Tailwind
// sizes are rem, so one root font-size shrinks text, padding and icons together.
// The choice lives in localStorage; phones default to dense, desktop to upstream.
import { useSyncExternalStore } from "react";
import { automaxPatch } from "./runner";

export type Density = "xs" | "s" | "m" | "normal";
export type FontChoice = "condensed" | "inter";

export const DENSITY_KEY = "automax.density";
export const FONT_KEY = "automax.font";
/** Root font size per level, in px (upstream is 16). */
export const DENSITY_ROOT_PX: Record<Density, number> = { xs: 11.5, s: 13, m: 14.5, normal: 16 };
export const DENSITY_LABELS: Record<Density, string> = { xs: "XS", s: "S", m: "M", normal: "L" };
export const DENSITY_ORDER: Density[] = ["xs", "s", "m", "normal"];
const PHONE_QUERY = "(max-width: 767px)";

function read(key: string): string | null {
  try { return globalThis.localStorage?.getItem(key) ?? null; } catch { return null; }
}

function isPhone(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia(PHONE_QUERY).matches;
}

/** Stored choice, else S on phones and M (one step denser than upstream) on wider screens. */
export function currentDensity(): Density {
  const stored = read(DENSITY_KEY);
  if (stored && stored in DENSITY_ROOT_PX) return stored as Density;
  return isPhone() ? "s" : "m";
}

export function currentFont(): FontChoice {
  return read(FONT_KEY) === "inter" ? "inter" : "condensed";
}

const listeners = new Set<() => void>();
let version = 0;

export function applyDensity(doc: Document = document) {
  const root = doc.documentElement;
  const density = currentDensity();
  root.dataset.axDensity = density;
  root.dataset.axFont = currentFont();
  root.style.fontSize = density === "normal" ? "" : `${DENSITY_ROOT_PX[density]}px`;
  version += 1;
  listeners.forEach(listener => listener());
}

export function setDensity(density: Density) {
  try { localStorage.setItem(DENSITY_KEY, density); } catch { /* private mode: still apply */ }
  applyDensity();
}

export function setFont(font: FontChoice) {
  try { localStorage.setItem(FONT_KEY, font); } catch { /* private mode: still apply */ }
  applyDensity();
}

/** Call once at startup: applies the stored choice and follows phone/desktop changes. */
export function startDensity() {
  if (!automaxPatch() || typeof document === "undefined") return;
  applyDensity();
  if (typeof window.matchMedia === "function") window.matchMedia(PHONE_QUERY).addEventListener?.("change", () => applyDensity());
}

export function useDensity(): { density: Density; font: FontChoice } {
  useSyncExternalStore(
    listener => { listeners.add(listener); return () => listeners.delete(listener); },
    () => version,
    () => version,
  );
  return { density: currentDensity(), font: currentFont() };
}
