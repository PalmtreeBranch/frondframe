import { FONT_METRICS, METRIC_GLYPHS } from "./font-metrics.ts";
import { findFont } from "./fonts.ts";

/** Measures text without a browser, so a layout can be computed anywhere. */

export type TypeSpec = {
  family: string;
  weight: number;
  /** Letter spacing in em. */
  tracking: number;
  upper?: boolean;
};

const AVERAGE = 0.52;
/** Scripts that set one character per em square. */
const FULL_WIDTH = /[\u1100-\u11ff\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uff60]/;

const glyphWidth = (character: string, glyphs: string | undefined): number => {
  if (FULL_WIDTH.test(character)) return 1;
  if (!glyphs) return AVERAGE;
  const plain = character.normalize("NFD")[0] ?? character;
  const index = METRIC_GLYPHS.indexOf(plain === "\u2019" ? "'" : plain === "\u00a0" ? " " : plain);
  return index === -1 ? AVERAGE : Number.parseInt(glyphs.slice(index * 2, index * 2 + 2), 36) / 1000;
};

/** Width in em. Multiply by the font size for pixels. */
export const textWidth = (text: string, { family, weight, tracking, upper }: TypeSpec): number => {
  const metrics = FONT_METRICS[family];
  const value = upper ? text.toUpperCase() : text;
  let width = 0;
  let count = 0;
  for (const character of value) {
    width += glyphWidth(character, metrics?.[0]);
    count += 1;
  }
  if (metrics) {
    const [lightest, heaviest] = findFont(family)?.weights ?? [weight, weight];
    const middle = (lightest + heaviest) / 2;
    const [, light, heavy] = metrics;
    if (weight < middle) width *= 1 + ((middle - weight) / (middle - lightest || 1)) * (light - 1);
    else if (weight > middle) width *= 1 + ((weight - middle) / (heaviest - middle || 1)) * (heavy - 1);
  }
  return width + tracking * count;
};

/** Words that stay on one line when there is room, and the width their styling adds in em. */
export type KeptPhrase = { text: string; extra: number };

export const phraseFits = (phrase: KeptPhrase, spec: TypeSpec, fontPx: number, boxWidth: number): boolean =>
  (textWidth(phrase.text, spec) + phrase.extra) * fontPx <= boxWidth;

/** Breaks between words the way a browser does and returns the lines. */
export const breakLines = (text: string, spec: TypeSpec, fontPx: number, boxWidth: number, kept?: KeptPhrase | null): string[] => {
  const at = kept?.text ? text.toLowerCase().indexOf(kept.text.toLowerCase()) : -1;
  const end = at + (kept?.text.length ?? 0);
  const joined = at >= 0 ? text.slice(at, end).replace(/\s+/g, "\u00a0") : "";
  const whole = kept && at >= 0 && phraseFits(kept, spec, fontPx, boxWidth);
  const words = (whole ? text.slice(0, at) + joined + text.slice(end) : text).trim().split(/[ \t\r\n]+/).filter(Boolean);
  const width = (line: string) => (textWidth(line, spec) + (kept && joined && (!whole || line.includes(joined)) ? kept.extra : 0)) * fontPx;
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    const candidate = line ? `${line} ${word}` : word;
    if (line && width(candidate) > boxWidth) {
      lines.push(line);
      line = word;
    } else {
      line = candidate;
    }
  }
  if (line) lines.push(line);
  return lines;
};

/** Letter spacing that suits a face at headline size. */
export const displayTracking = (family: string, upper: boolean): number => {
  const font = findFont(family);
  const average = textWidth("Quit at your own pace", { family, weight: font?.weights[0] ?? 600, tracking: 0 }) / 21;
  if (upper) return average < 0.42 ? 0 : -0.01;
  if (font?.kind === "serif") return -0.015;
  if (font?.kind === "mono" || average > 0.56) return -0.035;
  return average < 0.42 ? -0.005 : -0.028;
};
