import { describe, expect, it } from "vitest";
import { FRAME_MARK, sketchNote, summarizeSketch, type SketchElement } from "./summary";

const frame: SketchElement = { id: "f", type: "rectangle", x: 0, y: 0, width: 360, height: 640, customData: { [FRAME_MARK]: "Reel 9:16" } };
const box = (id: string, y: number, height = 150): SketchElement => ({ id, type: "rectangle", x: 20, y, width: 320, height });
const label = (id: string, containerId: string, text: string): SketchElement => ({ id, type: "text", x: 0, y: 0, width: 10, height: 10, text, containerId });

describe("summarizeSketch", () => {
  it("reads Muk's reel layout top to bottom with sizes", () => {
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
