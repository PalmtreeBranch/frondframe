/**
 * PNG without an alpha channel. App Store Connect rejects screenshots that
 * have one, and Google Play asks for 24-bit PNG, but browsers always write
 * RGBA. This encoder writes plain RGB and works in browsers and in Node.
 */

const SIGNATURE = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

const crc32 = (parts: Uint8Array[]): number => {
  let crc = 0xffffffff;
  for (const part of parts) {
    for (let index = 0; index < part.length; index += 1) crc = CRC_TABLE[(crc ^ part[index]!) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const chunk = (type: string, data: Uint8Array): Uint8Array => {
  const name = new TextEncoder().encode(type);
  const out = new Uint8Array(12 + data.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, data.length);
  out.set(name, 4);
  out.set(data, 8);
  view.setUint32(8 + data.length, crc32([name, data]));
  return out;
};

const deflate = async (bytes: Uint8Array): Promise<Uint8Array> => {
  const stream = new Blob([bytes as unknown as BlobPart]).stream().pipeThrough(new CompressionStream("deflate"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

/**
 * Encodes opaque RGB from RGBA pixels. Transparent pixels are placed on
 * `matte`, so nothing turns black by accident.
 */
export const encodeRgbPng = async (
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  matte: [number, number, number] = [255, 255, 255]
): Promise<Uint8Array> => {
  if (rgba.length < width * height * 4) throw new Error("Not enough pixel data for this size.");
  const stride = width * 3;
  const raw = new Uint8Array((stride + 1) * height);
  let previous = new Uint8Array(stride);
  let current = new Uint8Array(stride);
  const none = new Uint8Array(stride);
  const sub = new Uint8Array(stride);
  const up = new Uint8Array(stride);
  const avg = new Uint8Array(stride);
  const paeth = new Uint8Array(stride);

  for (let y = 0; y < height; y += 1) {
    let source = y * width * 4;
    for (let x = 0; x < stride; x += 3) {
      const alpha = rgba[source + 3]!;
      if (alpha === 255) {
        current[x] = rgba[source]!;
        current[x + 1] = rgba[source + 1]!;
        current[x + 2] = rgba[source + 2]!;
      } else {
        const share = alpha / 255;
        current[x] = Math.round(rgba[source]! * share + matte[0] * (1 - share));
        current[x + 1] = Math.round(rgba[source + 1]! * share + matte[1] * (1 - share));
        current[x + 2] = Math.round(rgba[source + 2]! * share + matte[2] * (1 - share));
      }
      source += 4;
    }
    let noneCost = 0;
    let subCost = 0;
    let upCost = 0;
    let avgCost = 0;
    let paethCost = 0;
    const sad = (v: number) => (v < 128 ? v : 256 - v);
    for (let x = 0; x < stride; x += 1) {
      const value = current[x]!;
      const left = x >= 3 ? current[x - 3]! : 0;
      const above = previous[x]!;
      const corner = x >= 3 ? previous[x - 3]! : 0;

      none[x] = value;
      noneCost += sad(value);

      const fSub = (value - left) & 0xff;
      sub[x] = fSub;
      subCost += sad(fSub);

      const fUp = (value - above) & 0xff;
      up[x] = fUp;
      upCost += sad(fUp);

      const fAvg = (value - ((left + above) >> 1)) & 0xff;
      avg[x] = fAvg;
      avgCost += sad(fAvg);

      const p = left + above - corner;
      const pa = Math.abs(p - left);
      const pb = Math.abs(p - above);
      const pc = Math.abs(p - corner);
      const pred = pa <= pb && pa <= pc ? left : pb <= pc ? above : corner;
      const fPaeth = (value - pred) & 0xff;
      paeth[x] = fPaeth;
      paethCost += sad(fPaeth);
    }
    let filterType = 0;
    let bestCost = noneCost;
    let bestRow = none;
    if (subCost < bestCost) [filterType, bestCost, bestRow] = [1, subCost, sub];
    if (upCost < bestCost) [filterType, bestCost, bestRow] = [2, upCost, up];
    if (avgCost < bestCost) [filterType, bestCost, bestRow] = [3, avgCost, avg];
    if (paethCost < bestCost) [filterType, bestCost, bestRow] = [4, paethCost, paeth];

    const offset = y * (stride + 1);
    raw[offset] = filterType;
    raw.set(bestRow, offset + 1);
    [previous, current] = [current, previous];
  }

  const header = new Uint8Array(13);
  const view = new DataView(header.buffer);
  view.setUint32(0, width);
  view.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);

  const parts = [
    SIGNATURE,
    chunk("IHDR", header),
    chunk("sRGB", new Uint8Array([0])),
    chunk("IDAT", await deflate(raw)),
    chunk("IEND", new Uint8Array()),
  ];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
};

export type ImageInfo = { type: "png" | "jpeg" | "webp" | "gif"; width: number; height: number; alpha: boolean };

/** Reads type and size from the first bytes of a picture, without decoding it. */
export const readImageInfo = (bytes: Uint8Array): ImageInfo | null => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const ascii = (start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));

  if (bytes.length > 26 && SIGNATURE.every((byte, index) => bytes[index] === byte)) {
    const colorType = bytes[25]!;
    return { type: "png", width: view.getUint32(16), height: view.getUint32(20), alpha: colorType === 4 || colorType === 6 };
  }
  if (bytes.length > 10 && ascii(0, 4) === "GIF8") {
    return { type: "gif", width: view.getUint16(6, true), height: view.getUint16(8, true), alpha: true };
  }
  if (bytes.length > 30 && ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") {
    const format = ascii(12, 4);
    if (format === "VP8X") {
      const read24 = (at: number) => bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16);
      return { type: "webp", width: read24(24) + 1, height: read24(27) + 1, alpha: Boolean(bytes[20]! & 0x10) };
    }
    if (format === "VP8L") {
      const bits = view.getUint32(21, true);
      return { type: "webp", width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1, alpha: Boolean((bits >> 28) & 1) };
    }
    if (format === "VP8 ") {
      return { type: "webp", width: view.getUint16(26, true) & 0x3fff, height: view.getUint16(28, true) & 0x3fff, alpha: false };
    }
    return null;
  }
  if (bytes.length > 4 && bytes[0] === 0xff && bytes[1] === 0xd8) {
    let at = 2;
    let orientation = 1;
    while (at + 9 < bytes.length) {
      if (bytes[at] !== 0xff) {
        at += 1;
        continue;
      }
      const marker = bytes[at + 1]!;
      if (marker === 0xff) {
        at += 1;
        continue;
      }
      if (marker === 0xe1 && at + 16 < bytes.length) {
        const segmentLength = view.getUint16(at + 2);
        const end = Math.min(bytes.length, at + 2 + segmentLength);
        if (ascii(at + 4, 6) === "Exif\0\0" && at + 18 <= end) {
          const tiff = at + 10;
          const little = ascii(tiff, 2) === "II";
          if (little || ascii(tiff, 2) === "MM") {
            const firstIfd = view.getUint32(tiff + 4, little);
            const ifd = tiff + firstIfd;
            if (ifd + 2 <= end) {
              const entries = view.getUint16(ifd, little);
              for (let i = 0; i < entries; i += 1) {
                const entry = ifd + 2 + i * 12;
                if (entry + 12 > end) break;
                if (view.getUint16(entry, little) === 0x0112) {
                  orientation = view.getUint16(entry + 8, little);
                  break;
                }
              }
            }
          }
        }
        at += 2 + segmentLength;
        continue;
      }
      const isFrame = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
      if (isFrame) {
        const width = view.getUint16(at + 7);
        const height = view.getUint16(at + 5);
        return orientation >= 5 && orientation <= 8 ? { type: "jpeg", width: height, height: width, alpha: false } : { type: "jpeg", width, height, alpha: false };
      }
      if (marker === 0xd8 || (marker >= 0xd0 && marker <= 0xd9)) {
        at += 2;
        continue;
      }
      at += 2 + view.getUint16(at + 2);
    }
  }
  return null;
};
