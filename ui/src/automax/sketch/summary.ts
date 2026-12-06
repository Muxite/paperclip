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
  customData?: Record<string, unknown>;
}

export interface SketchFrame {
  id: string;
  label: string;
  width: number;
  height: number;
}

/** Frame presets: a dashed, locked guide box so the drawing has a known canvas. */
export const SKETCH_FRAMES: SketchFrame[] = [
  { id: "reel", label: "Reel 9:16", width: 360, height: 640 },
  { id: "video", label: "Video 16:9", width: 640, height: 360 },
  { id: "square", label: "Square 1:1", width: 480, height: 480 },
  { id: "none", label: "Blank", width: 0, height: 0 },
];

export const FRAME_MARK = "automaxSketchFrame";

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

/**
 * Lines describing the sketch, top to bottom. Each labelled shape or loose text gets
 * one line with its position in the frame (or in the drawing when there is no frame).
 */
export function summarizeSketch(all: readonly SketchElement[]): { frame: string | null; lines: string[] } {
  const live = all.filter(el => !el.isDeleted);
  const frameEl = live.find(isFrame) ?? null;
  const drawn = live.filter(el => !isFrame(el));
  const ref = frameEl ?? bounds(drawn);
  if (!ref) return { frame: null, lines: [] };
  const byId = new Map(drawn.map(el => [el.id, el]));

  type Item = { el: Box; text: string };
  const items: Item[] = [];
  const labelled = new Set<string>();
  for (const el of drawn) {
    if (el.type !== "text" || !el.text?.trim()) continue;
    const container = el.containerId ? byId.get(el.containerId) : undefined;
    if (container) {
      labelled.add(container.id);
      const shape = SHAPE_NAMES[container.type] ?? container.type;
      const size = frameEl && container.type !== "arrow" && container.type !== "line"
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
  const frameLabel = frameEl && typeof frameEl.customData?.[FRAME_MARK] === "string"
    ? String(frameEl.customData[FRAME_MARK]) : null;
  return { frame: frameLabel, lines };
}

/** The markdown note added to the message so the agent knows what the files are. */
export function sketchNote(name: string, summary: { frame: string | null; lines: string[] }): string {
  const head = `Sketch attached: \`${name}.png\` is the drawing (look at it), \`${name}.excalidraw.json\` is the editable source.`;
  if (summary.lines.length === 0) return head;
  const where = summary.frame ? `Layout in a ${summary.frame} frame, top to bottom:` : "Labels, top to bottom:";
  return [head, where, ...summary.lines.map(line => `- ${line}`)].join("\n");
}
