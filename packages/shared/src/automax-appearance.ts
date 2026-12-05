// automax patch: more agent shapes and colours. Kept apart from upstream's
// generated palette tokens so a rebase only touches a few hook-in lines.

/** Body shapes the ClipLab character model already draws. "cap" is upstream's default. */
export const AGENT_SHAPES = ["cap", "capsule", "sphere"] as const;
export type AgentShape = typeof AGENT_SHAPES[number];

/** Extra two-tone palettes, appended after upstream's 17. */
export const AUTOMAX_COLORS = {
  "midnight-ink": { a: "#1b1f3b", b: "#6c7cff" },
  "forest-moss": { a: "#2f5d3a", b: "#b8e986" },
  "sunset-plum": { a: "#ff8a5b", b: "#5b2a86" },
  "ocean-glass": { a: "#0fb5ae", b: "#c6f4ff" },
  "rose-gold": { a: "#f7b2a3", b: "#b76e79" },
  "graphite": { a: "#3a3f44", b: "#9aa5b1" },
  "ember-ash": { a: "#ff4d00", b: "#2b2b2b" },
  "mint-chip": { a: "#c8ffe0", b: "#3a2e2a" },
  "lavender-haze": { a: "#c9b6ff", b: "#fbe7ff" },
  "citrus-zest": { a: "#ffe14d", b: "#ff7a00" },
  "glacier": { a: "#e8f6ff", b: "#5aa9e6" },
  "ruby": { a: "#ff2e55", b: "#7a0019" },
} as const;
export const AUTOMAX_PALETTE_ID_TUPLE = [
  "midnight-ink", "forest-moss", "sunset-plum", "ocean-glass", "rose-gold", "graphite",
  "ember-ash", "mint-chip", "lavender-haze", "citrus-zest", "glacier", "ruby",
] as const;

/** Upstream's palette count. The legacy id hash (and its DB migration) is fixed to it. */
export const LEGACY_PALETTE_COUNT = 17;
