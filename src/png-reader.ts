import { inflateSync } from "node:zlib";

/** Reads the 8-bit PNG files a browser writes. Only needed when they come with an alpha channel. */
export const decodePng = (png: Uint8Array): { width: number; height: number; rgba: Uint8Array } => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const parts: Uint8Array[] = [];
  let width = 0;
  let height = 0;
  let channels = 0;
  for (let at = 8; at + 12 <= png.length; ) {
    const length = view.getUint32(at);
    const type = String.fromCharCode(...png.subarray(at + 4, at + 8));
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      channels = png[at + 17] === 6 ? 4 : png[at + 17] === 2 ? 3 : 0;
      if (png[at + 16] !== 8 || channels === 0 || png[at + 20] !== 0) throw new Error("This kind of PNG is not supported.");
    }
    if (type === "IDAT") parts.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * channels;
  const rgba = new Uint8Array(width * height * 4).fill(255);
  let previous = new Uint8Array(stride);
  let current = new Uint8Array(stride);
  for (let y = 0; y < height; y += 1) {
    const start = y * (stride + 1);
    const filter = raw[start];
    for (let x = 0; x < stride; x += 1) {
      const left = x >= channels ? current[x - channels]! : 0;
      const above = previous[x]!;
      let guess = 0;
      if (filter === 1) guess = left;
      else if (filter === 2) guess = above;
      else if (filter === 3) guess = (left + above) >> 1;
      else if (filter === 4) {
        const corner = x >= channels ? previous[x - channels]! : 0;
        const estimate = left + above - corner;
        const toLeft = Math.abs(estimate - left);
        const toAbove = Math.abs(estimate - above);
        const toCorner = Math.abs(estimate - corner);
        guess = toLeft <= toAbove && toLeft <= toCorner ? left : toAbove <= toCorner ? above : corner;
      }
      current[x] = raw[start + 1 + x]! + guess;
    }
    for (let x = 0, from = 0, to = y * width * 4; x < width; x += 1, from += channels, to += 4) {
      rgba[to] = current[from]!;
      rgba[to + 1] = current[from + 1]!;
      rgba[to + 2] = current[from + 2]!;
      if (channels === 4) rgba[to + 3] = current[from + 3]!;
    }
    [previous, current] = [current, previous];
  }
  return { width, height, rgba };
};
