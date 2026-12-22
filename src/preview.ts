import type { Renderer } from "./render.ts";

/** Together with the text, an answer has to stay under the 1 MB that some assistants accept. */
const PREVIEW_BYTES = 700_000;
const PER_ROW = 3;

/** Small pictures of a set: three screens to a row, about as large as people see them in a store. */
export const previews = async (renderer: Renderer, pictures: Uint8Array[]): Promise<Buffer[]> => {
  if (pictures.length === 1) return [await renderer.sheet(pictures, { width: 480, maxBytes: 200_000 })];
  const rows = Array.from({ length: Math.ceil(pictures.length / PER_ROW) }, (_, index) => pictures.slice(index * PER_ROW, (index + 1) * PER_ROW));
  return Promise.all(rows.map((row) => renderer.sheet(row, { width: 400, maxBytes: Math.min(240_000, Math.floor(PREVIEW_BYTES / rows.length)) })));
};
