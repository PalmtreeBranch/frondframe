import { contrast, mix, normalizeHex, readableOn } from "./color.ts";
import { clampRegion, type CropRegion, type FrameTone } from "./devices.ts";
import { DEFAULT_DISPLAY_FONT, DEFAULT_TEXT_FONT, findFont } from "./fonts.ts";
import { LAYOUT_IDS, type LayoutId } from "./layout.ts";
import { snapRegion, type Line, type Pixels } from "./snap.ts";

/**
 * A set plan is the art direction for a whole set: one visual idea, and a
 * brief for each screen. It is plain JSON, so a model, an assistant or a person
 * can write it, and it can be turned into screens without any further model.
 */

export type Tone = "paper" | "deep" | "accent";
export type Finish = "flat" | "outline" | "glass" | "glow";
export type Emphasis = "none" | "color" | "marker" | "underline" | "italic";
export type PaletteColor = "paper" | "ink" | "deep" | "onDeep" | "accent";

export type BackdropShape =
  | { kind: "circle"; x: number; y: number; r: number; color: PaletteColor; opacity: number }
  | { kind: "ring"; x: number; y: number; r: number; width: number; color: PaletteColor; opacity: number }
  | { kind: "path"; d: string; fill: boolean; width: number; color: PaletteColor; opacity: number };

export type Focus = CropRegion & {
  label: string;
  /** Corner radius in percent of the region's width, when snap.ts found a card. */
  radius?: number;
  /** Where words and icons stand in and around the region, measured by snap.ts. */
  lines?: Line[];
};

export type ScreenPlan = {
  headline: string;
  /** Words from the headline that carry the emphasis, or "". */
  emphasis: string;
  subheadline: string;
  layout: LayoutId;
  tone: Tone;
  frame: FrameTone;
  focus: Focus | null;
};

export type SetPlan = {
  concept: string;
  fonts: { display: string; text: string; displayFile?: string; textFile?: string };
  type: { weight: number; case: "sentence" | "upper"; align: "left" | "center"; emphasis: Emphasis };
  /** Factors on top of the sizes a layout picks. 1 changes nothing. */
  size: { headline: number; device: number };
  palette: Record<PaletteColor, string>;
  finish: Finish;
  backdrop: BackdropShape[];
  screens: ScreenPlan[];
};

/** Choices people make in the interface. They always win over the plan. */
export type DesignOptions = {
  selectedStyle?: string;
  avoidCropping?: boolean;
  avoidCovering?: boolean;
  noShadows?: boolean;
  cleanBackground?: boolean;
  noBadges?: boolean;
  largeTypography?: boolean;
  noText?: boolean;
  monochrome?: boolean;
};

const DEFAULT_PALETTE: SetPlan["palette"] = {
  paper: "#f2f0ea",
  ink: "#151614",
  deep: "#16211c",
  onDeep: "#f7f6f1",
  accent: "#2f7d57",
};

/** How far `size` may go in either direction. */
export const SIZE_RANGE: readonly [number, number] = [0.75, 1.25];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const text = (value: unknown, max: number): string => {
  if (typeof value !== "string") return "";
  const clean = value
    .replace(/<[^>]*>/g, "")
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s*\u2014\s*/g, ", ")
    .replace(/\s+/g, " ")
    .trim();
  if ([...clean].length <= max) return clean;
  const cut = [...clean].slice(0, max).join("");
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), Math.floor(max * 0.6))).trim();
};

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : fallback;

const number = (value: unknown, min: number, max: number, fallback: number): number => {
  const parsed = typeof value === "string" ? Number.parseFloat(value) : Number(value);
  return value !== null && value !== "" && Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback;
};

const PALETTE_COLORS: readonly PaletteColor[] = ["paper", "ink", "deep", "onDeep", "accent"];

const normalizeShape = (value: unknown, stripWidth: number): BackdropShape[] => {
  if (!isObject(value)) return [];
  const color = oneOf(value.color, PALETTE_COLORS, "accent");
  const opacity = number(value.opacity, 0.04, 1, 0.2);
  if (value.kind === "path") {
    const d = typeof value.d === "string" ? value.d.trim() : "";
    if (!d || d.length > 1200 || !/^[MmLlHhVvCcSsQqTtAaZz0-9\s,.eE+-]+$/.test(d) || !/^[Mm]/.test(d)) return [];
    return [{ kind: "path", d, fill: value.fill !== false, width: number(value.width, 0.5, 60, 8), color, opacity }];
  }
  const x = number(value.x, -100, stripWidth + 100, 50);
  const y = number(value.y, -120, 340, 100);
  const r = number(value.r, 2, 220, 60);
  if (value.kind === "ring") return [{ kind: "ring", x, y, r, width: number(value.width, 0.5, 80, 8), color, opacity }];
  if (value.kind === "circle") return [{ kind: "circle", x, y, r, color, opacity }];
  return [];
};

const normalizeFocus = (value: unknown): Focus | null => {
  if (!isObject(value)) return null;
  const read = (key: string) => number(value[key], -1, 100, Number.NaN);
  const raw = { x: read("x"), y: read("y"), width: read("width"), height: read("height") };
  // Some models answer with shares of 1 instead of percentages.
  const scale = raw.x <= 1 && raw.y <= 1 && raw.width <= 1 && raw.height <= 1 ? 100 : 1;
  if (Object.values(raw).some((entry) => !Number.isFinite(entry)) || raw.width * scale < 8 || raw.height * scale < 2) return null;
  const region = clampRegion({
    x: raw.x * scale,
    y: raw.y * scale,
    width: raw.width * scale,
    height: raw.height * scale,
  });
  const radius = number(value.radius, 0, 40, Number.NaN);
  const lines = (Array.isArray(value.lines) ? value.lines : []).slice(0, 100).flatMap((entry: unknown): Line[] => {
    const [from, to] = Array.isArray(entry) ? entry.map((edge) => number(edge, 0, 100, Number.NaN)) : [];
    return from !== undefined && to !== undefined && from < to ? [[from, to]] : [];
  });
  return { ...region, label: text(value.label, 60), ...(Number.isFinite(radius) ? { radius } : {}), ...(lines.length > 0 ? { lines } : {}) };
};

/** Finds `emphasis` inside `headline` case-insensitively without slicing at mismatched Unicode case-folding offsets. */
export const findEmphasisRange = (headline: string, emphasis: string): [start: number, end: number] | null => {
  if (!emphasis || !headline) return null;
  const direct = headline.toLowerCase().indexOf(emphasis.toLowerCase());
  if (direct !== -1 && headline.toLowerCase().length === headline.length && emphasis.toLowerCase().length === emphasis.length) {
    return [direct, direct + emphasis.length];
  }
  const needle = emphasis.toLocaleLowerCase();
  const units = Array.from(headline);
  let lowered = "";
  const charStarts: number[] = [];
  let pos = 0;
  for (const unit of units) {
    const low = unit.toLocaleLowerCase();
    lowered += low;
    for (let i = 0; i < low.length; i += 1) charStarts.push(pos);
    pos += unit.length;
  }
  const found = lowered.indexOf(needle);
  if (found === -1) return null;
  const start = charStarts[found]!;
  const endCharIdx = found + needle.length;
  const end = endCharIdx >= charStarts.length ? headline.length : charStarts[endCharIdx]!;
  return end > start ? [start, end] : null;
};

const normalizeScreen = (value: unknown): ScreenPlan => {
  const source = isObject(value) ? value : {};
  const headline = text(source.headline, 64).replace(/[.!]+$/, "");
  const emphasis = text(source.emphasis, 40).replace(/[.!]+$/, "");
  return {
    headline,
    emphasis: emphasis && findEmphasisRange(headline, emphasis) ? emphasis : "",
    subheadline: text(source.subheadline, 96).replace(/(?<!\.)[.]$/, ""),
    layout: oneOf(source.layout, LAYOUT_IDS, "hero"),
    tone: oneOf(source.tone, ["paper", "deep", "accent"] as const, "paper"),
    frame: oneOf(source.frame, ["black", "silver"] as const, "black"),
    focus: normalizeFocus(source.focus),
  };
};

/** Turns whatever a model wrote into a complete, usable plan with one brief per screen. */
export const normalizePlan = (input: unknown, screenCount: number, options: DesignOptions = {}): SetPlan => {
  const source = isObject(input) ? (isObject(input.plan) ? input.plan : input) : {};
  const fonts = isObject(source.fonts) ? source.fonts : {};
  const type = isObject(source.type) ? source.type : {};
  const colors = isObject(source.palette) ? source.palette : {};
  const size = isObject(source.size) ? source.size : {};
  const factor = (value: unknown) => Number(number(value, SIZE_RANGE[0], SIZE_RANGE[1], 1).toFixed(2));

  const display = findFont(fonts.display) ?? findFont(DEFAULT_DISPLAY_FONT)!;
  const requestedText = findFont(fonts.text);
  const body = requestedText?.text ? requestedText : findFont(display.text ? display.family : DEFAULT_TEXT_FONT)!;
  const fontFile = (value: unknown): string | undefined => {
    if (typeof value !== "string") return undefined;
    const trimmed = value.trim();
    return trimmed && trimmed.length <= 300 && /\.(?:woff2|ttf|otf)$/i.test(trimmed) ? trimmed : undefined;
  };
  const customFamily = (value: unknown, fallback: string): string => {
    if (typeof value !== "string") return fallback;
    const cleaned = value.replace(/["'\\\r\n;{}]/g, "").trim().slice(0, 80);
    return cleaned || fallback;
  };
  const displayFile = fontFile(fonts.displayFile);
  const textFile = fontFile(fonts.textFile);
  const displayName = displayFile ? customFamily(fonts.display, display.family) : display.family;
  const textName = textFile ? customFamily(fonts.text, body.family) : body.family;

  const paper = normalizeHex(colors.paper, DEFAULT_PALETTE.paper);
  const deep = normalizeHex(colors.deep, DEFAULT_PALETTE.deep);
  const accent = normalizeHex(colors.accent, DEFAULT_PALETTE.accent);
  const ink = readableOn(paper, [normalizeHex(colors.ink, DEFAULT_PALETTE.ink), deep]);
  const onDeep = readableOn(deep, [normalizeHex(colors.onDeep, DEFAULT_PALETTE.onDeep), paper]);

  const rawScreens = Array.isArray(source.screens) ? source.screens : [];
  const screens = Array.from({ length: Math.max(1, screenCount) }, (_, index) => normalizeScreen(rawScreens[index]));
  const rawShapes = Array.isArray(source.backdrop) ? source.backdrop : [];

  return applyOptions(
    {
      concept: text(source.concept, 400),
      fonts: {
        display: displayName,
        text: textName,
        ...(displayFile ? { displayFile } : {}),
        ...(textFile ? { textFile } : {}),
      },
      type: {
        weight: Math.round(number(type.weight, display.weights[0], display.weights[1], Math.min(700, display.weights[1])) / 100) * 100,
        case: oneOf(type.case, ["sentence", "upper"] as const, "sentence"),
        align: oneOf(type.align, ["left", "center"] as const, "center"),
        emphasis: oneOf(type.emphasis, ["none", "color", "marker", "underline", "italic"] as const, "color"),
      },
      size: { headline: factor(size.headline), device: factor(size.device) },
      palette: { paper, ink, deep, onDeep, accent },
      finish: oneOf(source.finish, ["flat", "outline", "glass", "glow"] as const, "flat"),
      backdrop: rawShapes.slice(0, 6).flatMap((shape) => normalizeShape(shape, screens.length * 100)),
      screens,
    },
    options
  );
};

/**
 * Changes part of a plan. `changes` holds only what becomes different: groups
 * such as `palette` are merged key by key, `backdrop` is replaced as a whole,
 * and `screens` lists `{ screen: 1, headline: "…" }` entries, 1 being the first.
 */
export const mergePlan = (plan: SetPlan, changes: unknown, options: DesignOptions = {}): SetPlan => {
  if (!isObject(changes)) return applyOptions(plan, options);
  const merged = (key: "fonts" | "type" | "size" | "palette") => ({ ...plan[key], ...(isObject(changes[key]) ? changes[key] : {}) });
  const entries: Array<Record<string, unknown>> = plan.screens.map(() => ({}));
  (Array.isArray(changes.screens) ? changes.screens : []).forEach((entry: unknown, position) => {
    if (!isObject(entry)) return;
    const index = entry.screen === undefined ? position : Number(entry.screen) - 1;
    if (entries[index]) entries[index] = { ...entries[index], ...entry };
  });
  const next = normalizePlan(
    {
      concept: changes.concept ?? plan.concept,
      fonts: merged("fonts"),
      type: merged("type"),
      size: merged("size"),
      palette: merged("palette"),
      finish: changes.finish ?? plan.finish,
      backdrop: Array.isArray(changes.backdrop) ? changes.backdrop : plan.backdrop,
      screens: plan.screens.map((screen, index) => ({ ...screen, ...entries[index] })),
    },
    plan.screens.length
  );
  // Words that nobody asked to change stay exactly as they are, also when a person wrote them.
  const screens = next.screens.map((screen, index): ScreenPlan => {
    const before = plan.screens[index]!;
    const entry = entries[index]!;
    const headline = "headline" in entry ? screen.headline : before.headline;
    const emphasis = "emphasis" in entry || "headline" in entry ? screen.emphasis : before.emphasis;
    return {
      ...screen,
      headline,
      emphasis: findEmphasisRange(headline, emphasis) ? emphasis : "",
      subheadline: "subheadline" in entry ? screen.subheadline : before.subheadline,
    };
  });
  // So do the colors of the text: they were picked for a background that is still the same.
  const recolored = isObject(changes.palette) ? changes.palette : {};
  const palette = { ...next.palette };
  if (!("ink" in recolored || "paper" in recolored)) palette.ink = plan.palette.ink;
  if (!("onDeep" in recolored || "deep" in recolored)) palette.onDeep = plan.palette.onDeep;
  return applyOptions({ ...next, palette, screens }, options);
};

/** Applies the person's choices, so a plan can never override them. */
export const applyOptions = (plan: SetPlan, options: DesignOptions): SetPlan => {
  const liftAllowed = !options.avoidCovering && !options.noBadges;
  return {
    ...plan,
    palette: options.monochrome
      ? { ...plan.palette, accent: mix(plan.palette.deep, plan.palette.paper, 0.35) }
      : plan.palette,
    finish: options.noShadows && plan.finish === "glow" ? "flat" : plan.finish,
    backdrop: options.cleanBackground ? [] : plan.backdrop,
    screens: plan.screens.map((screen) => {
      let layout = screen.layout;
      if (layout === "lift" && (!liftAllowed || !screen.focus)) layout = "hero";
      if (options.avoidCropping && layout !== "flip") layout = "full";
      return {
        ...screen,
        layout,
        focus: liftAllowed ? screen.focus : null,
        ...(options.noText ? { headline: "", emphasis: "", subheadline: "" } : {}),
      };
    }),
  };
};

/**
 * Moves every focus region to the exact edges of what it points at. A region
 * that would still cut through something is dropped, and "lift" with it.
 */
export const snapPlan = (plan: SetPlan, pictures: Array<Pixels | null | undefined>): SetPlan => ({
  ...plan,
  screens: plan.screens.map((screen, index) => {
    const picture = pictures[index];
    if (!screen.focus || !picture) return screen;
    const { cuts, ...region } = snapRegion(picture, screen.focus);
    if (cuts) return { ...screen, focus: null, layout: screen.layout === "lift" ? "full" : screen.layout };
    return { ...screen, focus: { label: screen.focus.label, ...region } };
  }),
});

export type SurfaceColors = {
  background: string;
  ink: string;
  soft: string;
  /** For words and lines: can be read on the background. */
  accent: string;
  /** For filled boxes: closer to the real accent, because the words lie on it. */
  marker: string;
  onMarker: string;
};

/** The colors to use on one screen, with contrast already checked. */
export const surfaceColors = (plan: SetPlan, tone: Tone): SurfaceColors => {
  const { paper, ink, deep, onDeep, accent } = plan.palette;
  const background = tone === "paper" ? paper : tone === "deep" ? deep : accent;
  const text = tone === "paper" ? ink : tone === "deep" ? onDeep : readableOn(accent, [ink, onDeep, deep, paper], 5.5);
  // The accent has to be told apart from the background and still be readable at headline size.
  const accentHere =
    tone === "accent"
      ? readableOn(accent, [deep, paper, text], 3)
      : contrast(accent, background) >= 3
        ? accent
        : mix(accent, text, 0.45);
  let soft = mix(text, background, 0.3);
  if (contrast(soft, background) < 4.6) soft = mix(text, background, 0.12);
  const readable = contrast(accentHere, background) >= 3 ? accentHere : text;
  const marker = tone !== "accent" && contrast(accent, background) >= 1.5 ? accent : readable;
  return { background, ink: text, soft, accent: readable, marker, onMarker: readableOn(marker, [paper, deep, ink, onDeep], 5) };
};

const CLAIMS: Array<[RegExp, string]> = [
  [/#\s?1\b|\bno\.?\s?1\b|\bnumber one\b/i, "ranking"],
  [/\b(best|top[- ]rated|leading|world'?s)\b/i, "superlative"],
  [/\b\d[\d.,]*\s?(k|m|\+|million|thousand)?\s?(users|downloads|people|customers|reviews|ratings)\b/i, "numbers of users"],
  [/\b[1-5](\.\d)?\s?(stars?|\u2605)|\u2605{2,}/i, "rating"],
  [/\b(download|install|try|get it|buy) (now|today)\b/i, "call to action"],
  [/\b(free|sale|\d+% off)\b|[$€£]\s?\d/i, "price"],
  [/\b(award|editors'? choice|app of the (day|year))\b/i, "award"],
  [/\b(cure|cures|guaranteed?|clinically proven|doctor recommended)\b/i, "promise"],
];

/** Wording that stores often reject, unless the person wrote it themselves. */
export const findRiskyClaims = (copy: string, description = ""): string[] =>
  CLAIMS.filter(([pattern]) => pattern.test(copy) && !pattern.test(description)).map(([, label]) => label);
