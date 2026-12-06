import { describe, expect, it } from "vitest";
import { EXCALIDRAW_PNG_KEYWORD, asciiJson, insertPngText, readPngText } from "./pngText";

// Smallest valid 1x1 PNG.
const PNG = Uint8Array.from(atob(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=",
), c => c.charCodeAt(0));

describe("insertPngText", () => {
  it("adds a readable tEXt chunk before IEND and keeps the image intact", () => {
    const scene = asciiJson(JSON.stringify({ type: "excalidraw", elements: [{ text: "webcam 📷 カメラ" }] }));
    const out = insertPngText(PNG, EXCALIDRAW_PNG_KEYWORD, scene);
    expect(out.length).toBeGreaterThan(PNG.length);
    expect(Array.from(out.subarray(out.length - 12))).toEqual(Array.from(PNG.subarray(PNG.length - 12)));
    const text = readPngText(out)[EXCALIDRAW_PNG_KEYWORD];
    expect(JSON.parse(text).elements[0].text).toBe("webcam 📷 カメラ");
  });

  it("refuses non-PNG data", () => {
    expect(() => insertPngText(new Uint8Array(20), "k", "v")).toThrow("not a PNG");
  });
});
