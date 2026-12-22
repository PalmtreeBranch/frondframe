import { type Pixels } from "../src/core/snap.ts";

export type Rgb = [number, number, number];

/** A picture made of rectangles, painted in order. Rounded when a radius is given. */
export const paint = (
  width: number,
  height: number,
  background: Rgb,
  boxes: Array<{ x: number; y: number; w: number; h: number; color: Rgb; radius?: number }>
): Pixels => {
  const data = new Uint8Array(width * height * 3);
  for (let at = 0; at < data.length; at += 3) data.set(background, at);
  for (const { x, y, w, h, color, radius = 0 } of boxes) {
    for (let row = y; row < y + h; row += 1) {
      for (let column = x; column < x + w; column += 1) {
        const dx = Math.max(x + radius - column - 0.5, column + 0.5 - (x + w - radius), 0);
        const dy = Math.max(y + radius - row - 0.5, row + 0.5 - (y + h - radius), 0);
        if (dx * dx + dy * dy <= radius * radius || radius === 0) data.set(color, (row * width + column) * 3);
      }
    }
  }
  return { data, width, height, channels: 3 };
};

/** Short dark dashes that look like a line of words. */
export const words = (x: number, y: number, count: number, color: Rgb = [40, 40, 40]) =>
  Array.from({ length: count }, (_, index) => ({ x: x + index * 9, y, w: 5, h: 9, color }));

export const PLAN = {
  concept: "A calm set",
  palette: { paper: "#f3ead2", ink: "#17301f", deep: "#1d4a30", onDeep: "#f6f1df", accent: "#e0912f" },
  fonts: { display: "Bricolage Grotesque", text: "Inter" },
  type: { weight: 700, case: "sentence", align: "left", emphasis: "marker" },
  finish: "flat",
  backdrop: [
    { kind: "circle", x: 100, y: 120, r: 62, color: "accent", opacity: 0.9 },
    { kind: "path", d: "M0 170 L300 130 L300 218 L0 218 Z", fill: true, color: "deep", opacity: 0.95 },
  ],
  screens: [
    { headline: "Water at the right moment", emphasis: "right moment", subheadline: "Three plants are waiting", layout: "lift", tone: "paper", frame: "black", focus: { label: "Card", x: 5, y: 20, width: 90, height: 30 } },
    { headline: "Know every plant by heart", emphasis: "every plant", subheadline: "Soil moisture, week after week", layout: "flip", tone: "deep", frame: "silver", focus: null },
    { headline: "Light for each corner", emphasis: "each corner", subheadline: "", layout: "tilt", tone: "accent", frame: "black", focus: null },
  ],
};
