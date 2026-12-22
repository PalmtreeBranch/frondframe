export type Rgb = { r: number; g: number; b: number };

/** Accepts #rgb, #rrggbb and #rrggbbaa, with or without the #. */
export const parseHex = (input: unknown): Rgb | null => {
  if (typeof input !== "string") return null;
  const match = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(input.trim());
  if (!match) return null;
  let hex = match[1]!;
  if (hex.length === 3) hex = [...hex].map((char) => char + char).join("");
  return {
    r: Number.parseInt(hex.slice(0, 2), 16),
    g: Number.parseInt(hex.slice(2, 4), 16),
    b: Number.parseInt(hex.slice(4, 6), 16),
  };
};

export const toHex = ({ r, g, b }: Rgb): string =>
  `#${[r, g, b]
    .map((channel) => Math.max(0, Math.min(255, Math.round(channel))).toString(16).padStart(2, "0"))
    .join("")}`;

export const normalizeHex = (input: unknown, fallback: string): string => {
  const parsed = parseHex(input);
  return parsed ? toHex(parsed) : fallback;
};

export const luminance = (hex: string): number => {
  const rgb = parseHex(hex) ?? { r: 0, g: 0, b: 0 };
  const channel = (value: number) => {
    const scaled = value / 255;
    return scaled <= 0.04045 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b);
};

/** WCAG contrast ratio, from 1 to 21. */
export const contrast = (a: string, b: string): number => {
  const first = luminance(a);
  const second = luminance(b);
  return (Math.max(first, second) + 0.05) / (Math.min(first, second) + 0.05);
};

export const mix = (a: string, b: string, amount: number): string => {
  const first = parseHex(a) ?? { r: 0, g: 0, b: 0 };
  const second = parseHex(b) ?? { r: 0, g: 0, b: 0 };
  const blend = (from: number, to: number) => from + (to - from) * amount;
  return toHex({ r: blend(first.r, second.r), g: blend(first.g, second.g), b: blend(first.b, second.b) });
};

export const withAlpha = (hex: string, alpha: number): string => {
  const { r, g, b } = parseHex(hex) ?? { r: 0, g: 0, b: 0 };
  return `rgba(${r},${g},${b},${Number(alpha.toFixed(3))})`;
};

/** The preferred color if it can be read on the background, otherwise the best alternative. */
export const readableOn = (background: string, preferred: string[], minimum = 7): string => {
  const pass = preferred.find((color) => contrast(color, background) >= minimum);
  if (pass) return pass;
  const candidates = [...preferred, "#0b0d0c", "#ffffff"];
  return candidates.reduce((best, color) => (contrast(color, background) > contrast(best, background) ? color : best));
};
