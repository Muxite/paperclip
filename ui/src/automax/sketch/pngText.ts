// automax patch: embed the editable Excalidraw scene in the sketch PNG, so the
// one image an agent looks at can also be reopened and edited. Excalidraw's own
// exportToBlob skips this (only its save-to-disk path embeds), and its encoder is
// not a public export. Excalidraw reads a plain scene JSON from this tEXt chunk.

export const EXCALIDRAW_PNG_KEYWORD = "application/vnd.excalidraw+json";

let crcTable: Uint32Array | null = null;
function crc32(bytes: Uint8Array): number {
  if (!crcTable) {
    crcTable = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
      let c = n;
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      crcTable[n] = c >>> 0;
    }
  }
  let crc = 0xffffffff;
  for (const b of bytes) crc = crcTable[(crc ^ b) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

/** tEXt is Latin-1; escape anything else as JSON \u sequences so it stays valid JSON. */
export function asciiJson(json: string): string {
  return json.replace(/[\u007f-\uffff]/g, ch => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Return a copy of `png` with a tEXt chunk inserted just before IEND. */
export function insertPngText(png: Uint8Array, keyword: string, text: string): Uint8Array<ArrayBuffer> {
  const sig = [137, 80, 78, 71, 13, 10, 26, 10];
  if (png.length < 12 || sig.some((b, i) => png[i] !== b)) throw new Error("not a PNG");
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let iend = -1;
  for (let at = 8; at + 8 <= png.length;) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
    if (type === "IEND") { iend = at; break; }
    at += 12 + len;
  }
  if (iend < 0) throw new Error("PNG has no IEND chunk");
  const data = new Uint8Array(keyword.length + 1 + text.length);
  for (let i = 0; i < keyword.length; i++) data[i] = keyword.charCodeAt(i) & 0xff;
  data[keyword.length] = 0;
  for (let i = 0; i < text.length; i++) data[keyword.length + 1 + i] = text.charCodeAt(i) & 0xff;
  const chunk = new Uint8Array(12 + data.length);
  const cv = new DataView(chunk.buffer);
  cv.setUint32(0, data.length);
  chunk.set([116, 69, 88, 116], 4); // "tEXt"
  chunk.set(data, 8);
  cv.setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  const out = new Uint8Array(png.length + chunk.length);
  out.set(png.subarray(0, iend), 0);
  out.set(chunk, iend);
  out.set(png.subarray(iend), iend + chunk.length);
  return out;
}

/** Read every tEXt chunk (used by tests and handy for debugging). */
export function readPngText(png: Uint8Array): Record<string, string> {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const out: Record<string, string> = {};
  for (let at = 8; at + 8 <= png.length;) {
    const len = view.getUint32(at);
    const type = String.fromCharCode(png[at + 4], png[at + 5], png[at + 6], png[at + 7]);
    if (type === "tEXt") {
      const body = png.subarray(at + 8, at + 8 + len);
      const nul = body.indexOf(0);
      const dec = (b: Uint8Array) => Array.from(b, c => String.fromCharCode(c)).join("");
      out[dec(body.subarray(0, nul))] = dec(body.subarray(nul + 1));
      const crc = view.getUint32(at + 8 + len);
      if (crc !== crc32(png.subarray(at + 4, at + 8 + len))) throw new Error("bad tEXt CRC");
    }
    if (type === "IEND") break;
    at += 12 + len;
  }
  return out;
}
