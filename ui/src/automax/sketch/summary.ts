// automax patch: turn a sketch into a few plain lines an agent can read without
// vision ("top center: simulated video (box)"). Kept free of Excalidraw imports so
// it is cheap to test and does not pull the canvas bundle into the composer.

/** The fields of an Excalidraw element this summary reads. */
export interface SketchElement {
  id: string;
  type: string;
  x: number;
  y: number;
  width: number;
  height: number;
  isDeleted?: boolean;
  text?: string;
  containerId?: string | null;
  frameId?: string | null;
  name?: string | null;
  customData?: Record<string, unknown>;
}

export interface SketchFrame {
  id: string;
  label: string;
  width: number;
  height: number;
  /** Storyboards: a grid of panels, each `width` × `height`. */
  panels?: { cols: number; rows: number };
}

/**
 * Frame presets. A single frame is a dashed, locked guide box so the drawing has a
 * known canvas. A storyboard is a grid of real Excalidraw frames ("panels"): drawings
 * inside a panel move with it, panels can be dragged to reorder, and new ones added.
 */
export const SKETCH_FRAMES: SketchFrame[] = [
  { id: "reel", label: "Reel 9:16", width: 360, height: 640 },
  { id: "video", label: "Video 16:9", width: 640, height: 360 },
  { id: "square", label: "Square 1:1", width: 480, height: 480 },
  { id: "board-reel", label: "Storyboard 9:16", width: 180, height: 320, panels: { cols: 3, rows: 2 } },
  { id: "board-video", label: "Storyboard 16:9", width: 320, height: 180, panels: { cols: 3, rows: 2 } },
  { id: "board-square", label: "Storyboard 1:1", width: 240, height: 240, panels: { cols: 3, rows: 2 } },
  { id: "none", label: "Blank", width: 0, height: 0 },
];

export const FRAME_MARK = "automaxSketchFrame";
/** customData key on storyboard panels: the preset label they came from. */
export const PANEL_MARK = "automaxSketchPanel";
/** Space between panels; the row gap leaves room for a caption under each panel. */
export const PANEL_GAP_X = 40;
export const PANEL_GAP_Y = 110;

export function isStoryboard(presetId: string): boolean {
  return Boolean(SKETCH_FRAMES.find(p => p.id === presetId)?.panels);
}

/** Where the panels of a storyboard preset go, in reading order. */
export function panelSlots(presetId: string): Box[] {
  const preset = SKETCH_FRAMES.find(p => p.id === presetId);
  if (!preset?.panels) return [];
  const out: Box[] = [];
  for (let r = 0; r < preset.panels.rows; r++) {
    for (let c = 0; c < preset.panels.cols; c++) {
      out.push({ x: c * (preset.width + PANEL_GAP_X), y: r * (preset.height + PANEL_GAP_Y), width: preset.width, height: preset.height });
    }
  }
  return out;
}

/**
 * Sort panels left to right, then top to bottom. Panels whose vertical centres are
 * within half a panel of each other count as one row, so slightly dragged panels
 * keep their place.
 */
export function orderPanels<T extends Box>(panels: readonly T[]): T[] {
  return panelRows(panels).flat();
}

function panelRows<T extends Box>(panels: readonly T[]): T[][] {
  const sorted = [...panels].sort((a, b) => (a.y + a.height / 2) - (b.y + b.height / 2));
  const rows: T[][] = [];
  for (const p of sorted) {
    const row = rows[rows.length - 1];
    const cy = p.y + p.height / 2;
    if (row) {
      const first = row[0];
      if (Math.abs(cy - (first.y + first.height / 2)) < Math.max(first.height, p.height) / 2) {
        row.push(p);
        continue;
      }
    }
    rows.push([p]);
  }
  return rows.map(row => row.sort((a, b) => a.x - b.x));
}

/**
 * Where a new panel goes: after the last panel, in the same row while the row is
 * shorter than the first row, otherwise at the start of a new row.
 */
export function nextPanelSlot(panels: readonly Box[], fallback: Box): Box {
  const ordered = orderPanels(panels);
  if (ordered.length === 0) return { ...fallback, x: 0, y: 0 };
  const rows = panelRows(ordered);
  // One row so far: keep going right up to three panels, then wrap.
  const cols = rows.length === 1 ? Math.max(rows[0].length, 3) : rows[0].length;
  const last = rows[rows.length - 1];
  const tail = last[last.length - 1];
  if (last.length < cols) {
    return { x: tail.x + tail.width + PANEL_GAP_X, y: tail.y, width: tail.width, height: tail.height };
  }
  const top = Math.max(...last.map(p => p.y + p.height));
  return { x: rows[0][0].x, y: top + PANEL_GAP_Y, width: tail.width, height: tail.height };
}

const SHAPE_NAMES: Record<string, string> = {
  rectangle: "box",
  ellipse: "circle",
  diamond: "diamond",
  arrow: "arrow",
  line: "line",
  freedraw: "scribble",
  image: "image",
};

interface Box { x: number; y: number; width: number; height: number }

function isFrame(el: SketchElement) {
  return el.customData?.[FRAME_MARK] !== undefined;
}

function bounds(elements: Box[]): Box | null {
  if (elements.length === 0) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const el of elements) {
    // Arrows and lines can have negative width/height.
    const x1 = Math.min(el.x, el.x + el.width), x2 = Math.max(el.x, el.x + el.width);
    const y1 = Math.min(el.y, el.y + el.height), y2 = Math.max(el.y, el.y + el.height);
    minX = Math.min(minX, x1); minY = Math.min(minY, y1);
    maxX = Math.max(maxX, x2); maxY = Math.max(maxY, y2);
  }
  return { x: minX, y: minY, width: Math.max(1, maxX - minX), height: Math.max(1, maxY - minY) };
}

function place(el: Box, ref: Box): string {
  const cx = (el.x + el.width / 2 - ref.x) / ref.width;
  const cy = (el.y + el.height / 2 - ref.y) / ref.height;
  const v = cy < 1 / 3 ? "top" : cy < 2 / 3 ? "middle" : "bottom";
  const h = cx < 1 / 3 ? "left" : cx < 2 / 3 ? "center" : "right";
  const outside = cx < 0 || cx > 1 || cy < 0 || cy > 1;
  return outside ? "outside frame" : `${v} ${h}`;
}

function pct(part: number, whole: number) {
  return Math.round((Math.abs(part) / whole) * 100);
}

function clean(text: string) {
  return text.replace(/\s+/g, " ").trim();
}

/** One line per labelled shape or loose text, top to bottom, placed within `ref`. */
function describe(drawn: readonly SketchElement[], ref: Box, sized: boolean, byId: Map<string, SketchElement>): string[] {
  type Item = { el: Box; text: string };
  const items: Item[] = [];
  const labelled = new Set<string>();
  for (const el of drawn) {
    if (el.type !== "text" || !el.text?.trim()) continue;
    const container = el.containerId ? byId.get(el.containerId) : undefined;
    if (container) {
      labelled.add(container.id);
      const shape = SHAPE_NAMES[container.type] ?? container.type;
      const size = sized && container.type !== "arrow" && container.type !== "line"
        ? `, ${pct(container.width, ref.width)}% wide × ${pct(container.height, ref.height)}% tall`
        : "";
      items.push({ el: container, text: `${clean(el.text)} (${shape}${size})` });
    } else {
      items.push({ el, text: clean(el.text) });
    }
  }
  // A shape with no label inside it may still have loose text sitting on top of it;
  // only count truly unlabelled boxes so the agent knows they exist.
  const unlabelled = drawn.filter(el =>
    el.type !== "text" && !labelled.has(el.id) && SHAPE_NAMES[el.type] && el.type !== "arrow" && el.type !== "line" && el.type !== "freedraw");
  const arrows = drawn.filter(el => el.type === "arrow").length;
  const scribbles = drawn.filter(el => el.type === "freedraw").length;

  items.sort((a, b) => (a.el.y + a.el.height / 2) - (b.el.y + b.el.height / 2) || a.el.x - b.el.x);
  const lines = items.map(item => `${place(item.el, ref)}: ${item.text}`);
  for (const el of unlabelled) lines.push(`${place(el, ref)}: unlabelled ${SHAPE_NAMES[el.type]}`);
  const extras = [
    arrows ? `${arrows} arrow${arrows === 1 ? "" : "s"}` : "",
    scribbles ? `${scribbles} freehand stroke${scribbles === 1 ? "" : "s"}` : "",
  ].filter(Boolean);
  if (extras.length) lines.push(`also: ${extras.join(", ")} (see image)`);
  return lines;
}

export interface PanelSummary {
  /** 1-based reading-order number. */
  index: number;
  /** The panel's own name when it was renamed from its number. */
  name: string | null;
  caption: string | null;
  lines: string[];
}

export interface SketchSummary {
  frame: string | null;
  lines: string[];
  panels?: PanelSummary[];
}

/**
 * Lines describing the sketch, top to bottom. Each labelled shape or loose text gets
 * one line with its position in the frame (or in the drawing when there is no frame).
 * A storyboard (any Excalidraw frames in the scene) is described panel by panel in
 * reading order; loose text just under a panel is that panel's caption.
 */
export function summarizeSketch(all: readonly SketchElement[]): SketchSummary {
  const live = all.filter(el => !el.isDeleted);
  const byId = new Map(live.map(el => [el.id, el]));
  const panelEls = live.filter(el => el.type === "frame");
  if (panelEls.length > 0) return summarizeBoard(live, panelEls, byId);

  const frameEl = live.find(isFrame) ?? null;
  const drawn = live.filter(el => !isFrame(el));
  const ref = frameEl ?? bounds(drawn);
  if (!ref) return { frame: null, lines: [] };
  const lines = describe(drawn, ref, Boolean(frameEl), byId);
  const frameLabel = frameEl && typeof frameEl.customData?.[FRAME_MARK] === "string"
    ? String(frameEl.customData[FRAME_MARK]) : null;
  return { frame: frameLabel, lines };
}

function summarizeBoard(live: SketchElement[], panelEls: SketchElement[], byId: Map<string, SketchElement>): SketchSummary {
  const ordered = orderPanels(panelEls);
  const inPanel = new Map<string, SketchElement[]>(ordered.map(p => [p.id, []]));
  const outside: SketchElement[] = [];
  for (const el of live) {
    if (el.type === "frame") continue;
    // A label belongs wherever its container is.
    const owner = el.containerId ? byId.get(el.containerId) ?? el : el;
    const list = owner.frameId ? inPanel.get(owner.frameId) : undefined;
    if (list) list.push(el);
    else outside.push(el);
  }
  // Loose text sitting just under a panel (within the row gap) is its caption.
  const captions = new Map<string, string[]>();
  const rest: SketchElement[] = [];
  for (const el of outside) {
    if (el.type === "text" && !el.containerId && el.text?.trim()) {
      const cx = el.x + el.width / 2;
      const top = el.y;
      const owner = ordered.find(p => cx >= p.x && cx <= p.x + p.width && top >= p.y + p.height - 4 && top <= p.y + p.height + PANEL_GAP_Y);
      if (owner) {
        captions.set(owner.id, [...(captions.get(owner.id) ?? []), clean(el.text)]);
        continue;
      }
    }
    rest.push(el);
  }
  const panels = ordered.map((p, i): PanelSummary => {
    const name = p.name?.trim() && p.name.trim() !== String(i + 1) && !/^(frame|panel)\s*\d*$/i.test(p.name.trim()) ? p.name.trim() : null;
    return {
      index: i + 1,
      name,
      caption: captions.get(p.id)?.join(" / ") ?? null,
      lines: describe(inPanel.get(p.id) ?? [], p, true, byId),
    };
  });
  const restRef = bounds(rest);
  const lines = restRef ? describe(rest, restRef, false, byId) : [];
  const marked = panelEls.find(p => typeof p.customData?.[PANEL_MARK] === "string");
  return { frame: marked ? String(marked.customData![PANEL_MARK]) : "Storyboard", lines, panels };
}

/** The markdown note added to the message so the agent knows what the files are. */
export function sketchNote(name: string, summary: SketchSummary): string {
  const head = `Sketch attached: \`${name}.png\` is the drawing (look at it), \`${name}.excalidraw.json\` is the editable source.`;
  if (summary.panels?.length) {
    const out = [head, `Storyboard (${summary.frame ?? "panels"}), ${summary.panels.length} panel${summary.panels.length === 1 ? "" : "s"}, left to right then down:`];
    for (const p of summary.panels) {
      const title = [`${p.index}.`, p.name ? `**${p.name}**` : null, p.caption ? `caption: "${p.caption}"` : null, p.lines.length === 0 && !p.caption ? "(empty)" : null]
        .filter(Boolean).join(" ");
      out.push(title);
      for (const line of p.lines) out.push(`   - ${line}`);
    }
    if (summary.lines.length) {
      out.push("Outside the panels:");
      for (const line of summary.lines) out.push(`- ${line}`);
    }
    return out.join("\n");
  }
  if (summary.lines.length === 0) return head;
  const where = summary.frame ? `Layout in a ${summary.frame} frame, top to bottom:` : "Labels, top to bottom:";
  return [head, where, ...summary.lines.map(line => `- ${line}`)].join("\n");
}
