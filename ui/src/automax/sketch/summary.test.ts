import { describe, expect, it } from "vitest";
import {
  FRAME_MARK, PANEL_GAP_X, PANEL_GAP_Y, PANEL_MARK, isStoryboard, nextPanelSlot, orderPanels, panelSlots,
  sketchNote, summarizeSketch, type SketchElement,
} from "./summary";

const frame: SketchElement = { id: "f", type: "rectangle", x: 0, y: 0, width: 360, height: 640, customData: { [FRAME_MARK]: "Reel 9:16" } };
const box = (id: string, y: number, height = 150): SketchElement => ({ id, type: "rectangle", x: 20, y, width: 320, height });
const label = (id: string, containerId: string, text: string): SketchElement => ({ id, type: "text", x: 0, y: 0, width: 10, height: 10, text, containerId });

describe("summarizeSketch", () => {
  it("reads a reel layout top to bottom with sizes", () => {
    const out = summarizeSketch([
      frame,
      box("webcam", 470), label("t3", "webcam", "webcam"),
      box("sim", 20, 250), label("t1", "sim", "simulated\nvideo"),
      { id: "cap", type: "text", x: 120, y: 305, width: 120, height: 30, text: "CAPTION" },
    ]);
    expect(out.frame).toBe("Reel 9:16");
    expect(out.lines).toEqual([
      "top center: simulated video (box, 89% wide × 39% tall)",
      "middle center: CAPTION",
      "bottom center: webcam (box, 89% wide × 23% tall)",
    ]);
  });

  it("uses the drawing's own bounds without a frame and notes extras", () => {
    const out = summarizeSketch([
      { id: "a", type: "text", x: 0, y: 0, width: 50, height: 20, text: "left" },
      { id: "b", type: "text", x: 500, y: 0, width: 50, height: 20, text: "right" },
      { id: "e", type: "ellipse", x: 250, y: 300, width: 40, height: 40 },
      { id: "arr", type: "arrow", x: 0, y: 0, width: -30, height: 40 },
      { id: "gone", type: "text", x: 0, y: 0, width: 1, height: 1, text: "deleted", isDeleted: true },
    ]);
    expect(out.frame).toBeNull();
    expect(out.lines).toEqual(["top left: left", "top right: right", "bottom center: unlabelled circle", "also: 1 arrow (see image)"]);
  });

  it("is empty for an empty scene", () => {
    expect(summarizeSketch([frame]).lines).toEqual([]);
  });
});

describe("sketchNote", () => {
  it("names both files and lists the layout", () => {
    expect(sketchNote("sketch-1", { frame: "Reel 9:16", lines: ["top center: x"] })).toBe(
      "Sketch attached: `sketch-1.png` is the drawing (look at it), `sketch-1.excalidraw.json` is the editable source.\n" +
      "Layout in a Reel 9:16 frame, top to bottom:\n- top center: x",
    );
  });
});

describe("storyboards", () => {
  const panel = (id: string, x: number, y: number, name: string | null = null): SketchElement =>
    ({ id, type: "frame", x, y, width: 180, height: 320, name, customData: { [PANEL_MARK]: "Storyboard 9:16" } });

  it("lays out the preset grid in reading order", () => {
    const slots = panelSlots("board-reel");
    expect(slots).toHaveLength(6);
    expect(slots[1]).toEqual({ x: 180 + PANEL_GAP_X, y: 0, width: 180, height: 320 });
    expect(slots[3]).toEqual({ x: 0, y: 320 + PANEL_GAP_Y, width: 180, height: 320 });
    expect(isStoryboard("board-reel")).toBe(true);
    expect(isStoryboard("reel")).toBe(false);
    expect(panelSlots("reel")).toEqual([]);
  });

  it("orders slightly dragged panels by row, then left to right", () => {
    const out = orderPanels([panel("c", 0, 440), panel("b", 230, 12), panel("a", 5, -20)]);
    expect(out.map(p => p.id)).toEqual(["a", "b", "c"]);
  });

  it("puts a new panel after the last one, wrapping to a new row", () => {
    const size = { x: 0, y: 0, width: 180, height: 320 };
    expect(nextPanelSlot([], size)).toEqual(size);
    expect(nextPanelSlot([panel("a", 0, 0)], size)).toEqual({ x: 220, y: 0, width: 180, height: 320 });
    const full = panelSlots("board-reel").map((b, i) => panel(String(i), b.x, b.y));
    expect(nextPanelSlot(full, size)).toEqual({ x: 0, y: 2 * (320 + PANEL_GAP_Y), width: 180, height: 320 });
    expect(nextPanelSlot(full.slice(0, 4), size)).toEqual({ x: 220, y: 320 + PANEL_GAP_Y, width: 180, height: 320 });
  });

  it("describes each panel with its caption, in reading order", () => {
    const out = summarizeSketch([
      panel("p2", 220, 0), panel("p1", 0, 0, "Hook"), panel("p3", 0, 430),
      { id: "b1", type: "rectangle", x: 10, y: 10, width: 160, height: 100, frameId: "p1" },
      { id: "t1", type: "text", x: 0, y: 0, width: 10, height: 10, text: "laptop slam", containerId: "b1", frameId: "p1" },
      { id: "s2", type: "freedraw", x: 240, y: 200, width: 20, height: 20, frameId: "p2" },
      { id: "cap1", type: "text", x: 20, y: 335, width: 100, height: 20, text: "SFX: bang" },
      { id: "loose", type: "text", x: 900, y: 900, width: 60, height: 20, text: "music: lofi" },
    ]);
    expect(out.frame).toBe("Storyboard 9:16");
    expect(out.panels).toEqual([
      { index: 1, name: "Hook", caption: "SFX: bang", lines: ["top center: laptop slam (box, 89% wide × 31% tall)"] },
      { index: 2, name: null, caption: null, lines: ["also: 1 freehand stroke (see image)"] },
      { index: 3, name: null, caption: null, lines: [] },
    ]);
    expect(out.lines).toEqual(["middle center: music: lofi"]);
    const note = sketchNote("sketch-1", out);
    expect(note).toContain("Storyboard (Storyboard 9:16), 3 panels, left to right then down:");
    expect(note).toContain('1. **Hook** caption: "SFX: bang"\n   - top center: laptop slam');
    expect(note).toContain("3. (empty)");
    expect(note).toContain("Outside the panels:\n- middle center: music: lofi");
  });
});
