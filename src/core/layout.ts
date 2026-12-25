import { frameHeightRatio, screenInset, type CropRegion } from "./devices.ts";
import { type DeviceType } from "./sizes.ts";
import { type Line } from "./snap.ts";
import { breakLines, phraseFits, textWidth, type KeptPhrase, type TypeSpec } from "./type.ts";

/**
 * All geometry lives here. Models are poor at arithmetic and good at taste, so
 * they choose a layout by name and this file turns it into pixels.
 */

export const LAYOUTS = {
  hero: "Text on top, large device below that runs off the bottom edge. The safe default.",
  full: "Text on top, the whole device visible below it.",
  flip: "Device on top running off the top edge, text underneath. Good when the important part is low on the screen.",
  lift: "Like hero, with one real piece of the interface enlarged and lifted off the device. Needs a focus region.",
  tilt: "Left-aligned text, a tilted device that runs off the right and bottom edges. Energetic; use once or twice per set.",
  statement: "A very large headline fills the upper half, the device rises from below. For the strongest promise.",
} as const;

export type LayoutId = keyof typeof LAYOUTS;
export const LAYOUT_IDS = Object.keys(LAYOUTS) as LayoutId[];

export type Box = { left: number; top: number; width: number; height: number };

export type ScreenLayout = {
  layout: LayoutId;
  canvas: { width: number; height: number };
  /** The text must stay inside this box. Absent when the set has no text. */
  text: Box | null;
  align: "left" | "center";
  headlinePx: number;
  headlineLineHeight: number;
  /** True when the emphasized words stay together on one line. */
  emphasisWhole: boolean;
  subheadlinePx: number;
  gapPx: number;
  marginPx: number;
  device: { left: number; top: number; width: number; height: number; rotate: number };
  /** The lifted piece of interface, when the layout has one. */
  crop: (CropRegion & { left: number; top: number; cardWidth: number; cardHeight: number; radius: number }) | null;
};

type Scale = { margin: number; headline: number; large: number; statement: number; min: number; sub: number; device: number };

const SCALES: Record<DeviceType, Scale> = {
  iphone: { margin: 0.075, headline: 0.106, large: 0.132, statement: 0.168, min: 0.078, sub: 0.04, device: 0.84 },
  android: { margin: 0.075, headline: 0.104, large: 0.128, statement: 0.158, min: 0.076, sub: 0.04, device: 0.82 },
  ipad: { margin: 0.08, headline: 0.078, large: 0.098, statement: 0.124, min: 0.058, sub: 0.029, device: 0.88 },
  "android-tablet": { margin: 0.08, headline: 0.092, large: 0.114, statement: 0.142, min: 0.066, sub: 0.034, device: 0.9 },
};

export const HEADLINE_LINE_HEIGHT = 1.02;
/** A marker is a filled box, so it needs air above and below or it cuts into the letters around it. */
export const MARKER_LINE_HEIGHT = 1.2;
export const MARKER_PADDING = 0.14;
export const SUBHEADLINE_LINE_HEIGHT = 1.32;

export type LayoutInput = {
  layout: LayoutId;
  headline: string;
  /** Words from the headline that carry the emphasis. */
  emphasis?: string;
  subheadline: string;
  align: "left" | "center";
  focus: (CropRegion & { radius?: number; lines?: Line[] }) | null;
};

export type LayoutContext = {
  canvasWidth: number;
  canvasHeight: number;
  device: DeviceType;
  imageAspect?: number | null;
  headlineType: TypeSpec;
  textType: TypeSpec;
  /** The emphasis is a filled box behind the words. */
  marker?: boolean;
  largeType?: boolean;
  noText?: boolean;
  /** Show the whole device on every screen, including flip. */
  avoidCropping?: boolean;
  /** Factors on top of the sizes below, see SetPlan. */
  size?: { headline: number; device: number };
};

const TILT_DEGREES = -8;
/** Share of a device that has to be out of sight before a cut at its top looks intended. */
const CLEAR_CUT = 0.1;
/** How far a lifted card reaches over the edges of the original below it, as a share of the canvas width. */
const RIM = 0.004;

type TextMetrics = Pick<ScreenLayout, "headlinePx" | "headlineLineHeight" | "emphasisWhole" | "subheadlinePx" | "gapPx"> & { height: number };

const keptPhrase = (input: LayoutInput, context: LayoutContext): KeptPhrase | null =>
  context.marker && input.emphasis ? { text: input.emphasis, extra: MARKER_PADDING * 2 } : null;

const maxHeadlineLines = (layout: LayoutId, { largeType, size }: LayoutContext) =>
  (layout === "statement" ? 4 : largeType ? 3 : 2) + ((size?.headline ?? 1) > 1.1 ? 1 : 0);

/** The largest size at which the headline keeps to its lines and no word is wider than the box. */
const headlineSize = (input: LayoutInput, context: LayoutContext, boxWidth: number): number => {
  const scale = SCALES[context.device];
  const share = input.layout === "statement" ? scale.statement : context.largeType ? scale.large : scale.headline;
  const factor = context.size?.headline ?? 1;
  const max = Math.round(context.canvasWidth * share * factor);
  const min = Math.round(context.canvasWidth * scale.min * Math.min(1, factor));
  const longest = Math.max(0, ...input.headline.split(/\s+/).map((word) => textWidth(word, context.headlineType)));
  const lines = maxHeadlineLines(input.layout, context);
  const kept = keptPhrase(input, context);
  const largest = (accept: (size: number) => boolean): number => {
    for (let size = max; size > min; size -= 2) {
      if (longest * size <= boxWidth && breakLines(input.headline, context.headlineType, size, boxWidth, kept).length <= lines && accept(size)) return size;
    }
    return min;
  };
  const free = largest(() => true);
  if (!kept) return free;
  // A marker looks best in one piece, but not at any price.
  const whole = largest((size) => phraseFits(kept, context.headlineType, size, boxWidth));
  return whole >= free * 0.82 ? whole : free;
};

const measureAt = (input: LayoutInput, context: LayoutContext, headlinePx: number, boxWidth: number): TextMetrics => {
  // The second line follows the headline, but only half as much.
  const subheadlinePx = Math.round(context.canvasWidth * SCALES[context.device].sub * (1 + ((context.size?.headline ?? 1) - 1) / 2));
  const kept = keptPhrase(input, context);
  const headlineLineHeight = context.marker ? MARKER_LINE_HEIGHT : HEADLINE_LINE_HEIGHT;
  const headlineLines = breakLines(input.headline, context.headlineType, headlinePx, boxWidth, kept).length;
  const subLines = breakLines(input.subheadline, context.textType, subheadlinePx, boxWidth).length;
  const gapPx = headlineLines > 0 && subLines > 0 ? Math.round(headlinePx * 0.24) : 0;
  const height =
    headlineLines * headlinePx * headlineLineHeight +
    gapPx +
    subLines * subheadlinePx * SUBHEADLINE_LINE_HEIGHT +
    // Room for the tails of g and y under the last headline line.
    (subLines === 0 ? headlinePx * 0.1 : 0);
  return {
    headlinePx,
    headlineLineHeight,
    emphasisWhole: Boolean(kept && phraseFits(kept, context.headlineType, headlinePx, boxWidth)),
    subheadlinePx,
    gapPx,
    height: Math.ceil(height),
  };
};

type LiftedCard = {
  /** The size it should have, and the middle it should have. */
  width: number;
  centerY: number;
  widest: number;
  /** Height divided by width. */
  shape: number;
  /** Where the card may lie, from its highest to its lowest edge. */
  range: [from: number, to: number];
  /** The smaller original below it, which has to stay covered. */
  original: [from: number, to: number];
  /** Where words and icons stand on the screen below. */
  lines: Line[];
  /** Space between an edge and the words that stay in sight. */
  air: number;
  /** How far the card may move. */
  reach: number;
};

/**
 * The size and place of the lifted card. It may grow, shrink and move a little,
 * so that its edges do not run through a line of words or an icon.
 */
const settleCard = ({ width: wanted, centerY, widest, shape, range, original, lines, air, reach }: LiftedCard): { width: number; height: number; top: number } => {
  // Words that stay in sight get some air, above the top edge and below the bottom edge. The others have to vanish whole.
  const cut = (edge: number, side: "top" | "bottom"): number => {
    if (lines.some(([from, to]) => edge > from - air * 0.4 && edge < to + air * 0.4)) return 1;
    return lines.some(([from, to]) => (side === "top" ? edge > from && edge < to + air : edge > from - air && edge < to)) ? 0.6 : 0;
  };
  let best = { width: wanted, height: 0, top: 0 };
  let least = Infinity;
  for (let change = -10; change <= 10; change += 1) {
    const width = Math.round(wanted * (1 + change / 100));
    if (width > widest && change > 0) continue;
    const height = Math.round(width * shape);
    const middle = Math.max(range[0], Math.min(range[1] - height, centerY - height / 2));
    for (let step = -32; step <= 32; step += 1) {
      const top = Math.round(middle + (step / 32) * reach);
      if (step !== 0 && (top < range[0] || top + height > range[1])) continue;
      // Sizes are whole pixels, so the last one is not worth a move.
      const bare = top > original[0] + 1 || top + height < original[1] - 1 ? 2 : 0;
      const cost = bare + cut(top, "top") + cut(top + height, "bottom") + Math.abs(change) * 0.03 + (Math.abs(step) / 32) * 0.25;
      if (cost < least) [best, least] = [{ width, height, top }, cost];
    }
  }
  return best;
};

const place = (input: LayoutInput, context: LayoutContext, text: TextMetrics): ScreenLayout => {
  const { canvasWidth: W, canvasHeight: H, device, noText } = context;
  const factor = context.size?.device ?? 1;
  const scale = { ...SCALES[device], device: Math.min(0.98, SCALES[device].device * factor) };
  const ratio = frameHeightRatio(device, context.imageAspect);
  const margin = Math.round(W * scale.margin);
  const topMargin = Math.round(H * 0.054);
  const gap = Math.round(H * 0.026);
  const bottomMargin = Math.round(H * 0.034);
  const layout = input.layout;
  const textTop = layout === "flip" ? Math.round(H - H * 0.058 - text.height) : topMargin;

  let width = Math.round(W * scale.device);
  let top: number;
  let left: number;
  let rotate = 0;

  if (noText) {
    // Without text the device carries the whole screen.
    const cropped = layout !== "full" && !context.avoidCropping;
    const widest = W * Math.min(1, 0.9 * factor);
    width = Math.round(Math.min(widest, cropped ? widest : (H - bottomMargin * 2) / ratio));
    top = cropped ? Math.round(H * 0.07) : Math.round((H - width * ratio) / 2);
    left = Math.round((W - width) / 2);
  } else if (layout === "flip") {
    const bottom = textTop - gap;
    if (context.avoidCropping) {
      width = Math.max(1, Math.floor(Math.min(width, (bottom - bottomMargin) / ratio)));
    } else {
      const hidden = () => (width * ratio - bottom) / (width * ratio);
      // A cut through the camera or the clock looks like a mistake: show the whole device, or cut clearly below it.
      if (hidden() < CLEAR_CUT) {
        const whole = Math.round(Math.min(width, (bottom - bottomMargin) / ratio));
        width = whole >= W * 0.7 * Math.min(1, factor) ? whole : Math.round(Math.min(W * 0.94, bottom / ((1 - CLEAR_CUT) * ratio)));
        if (hidden() < CLEAR_CUT - 0.01) width = whole;
      }
    }
    top = Math.round(bottom - width * ratio);
    left = Math.round((W - width) / 2);
  } else if (layout === "tilt") {
    rotate = TILT_DEGREES;
    width = Math.round(W * Math.min(0.96 * Math.max(1, factor), scale.device + 0.08));
    const radians = (Math.abs(rotate) * Math.PI) / 180;
    const rise = (width / 2) * Math.sin(radians) + ((width * ratio) / 2) * Math.cos(radians);
    // The raised corner is on the right, away from the text, so the device can sit a little higher.
    const highest = textTop + text.height + gap * 0.4;
    const centerY = highest + rise;
    top = Math.round(centerY - (width * ratio) / 2);
    left = Math.round(W * 0.6 - width / 2);
  } else {
    top = Math.round(textTop + text.height + gap);
    const available = H - top;
    const fullWidth = Math.floor(Math.min(W * scale.device, (available - bottomMargin) / ratio));
    if (layout === "full") {
      width = fullWidth;
    } else {
      if (layout === "statement") width = Math.round(W * Math.min(0.92 * Math.max(1, factor), 0.98, scale.device + 0.04));
      const hidden = () => (top + width * ratio - H) / (width * ratio);
      // A device that is only just cut off looks like a mistake: crop clearly or not at all.
      if (hidden() < 0.07) width = factor < 1 ? fullWidth : Math.round(Math.min(W * 0.94, (available / 0.93) / ratio));
      if (hidden() < 0.05) width = fullWidth;
    }
    left = Math.round((W - width) / 2);
  }

  const inset = screenInset(device, context.imageAspect);
  const lifted = layout === "lift" ? input.focus : null;
  if (lifted) {
    // The enlarged card lies on top of the original. When that sits low, a smaller device brings all of it into the picture.
    const available = H - bottomMargin - RIM * W - top;
    const end = inset.y + ((lifted.y + lifted.height) / 100) * (1 - inset.y * 2);
    const fitting = Math.floor((available / (ratio * end)) * factor);
    if (fitting < width) {
      width = fitting;
      if ((top + width * ratio - H) / (width * ratio) < 0.07) width = Math.min(width, Math.floor((H - bottomMargin - top) / ratio));
      left = Math.round((W - width) / 2);
    }
  }

  // Somebody asked for a smaller device: let the free space sit around it, not on one side.
  if (!noText && factor < 1 && rotate === 0) {
    const [from, to] = layout === "flip" ? [bottomMargin, textTop - gap] : [textTop + text.height + gap, H - bottomMargin];
    if (width * ratio < to - from) top = Math.round(from + (to - from - width * ratio) / 2);
  }

  const deviceBox = { left, top, width, height: Math.round(width * ratio), rotate };

  let crop: ScreenLayout["crop"] = null;
  if (lifted) {
    const region = lifted;
    const screenWidth = width * inset.width;
    const screenHeight = deviceBox.height * (1 - inset.y * 2);
    const screenTop = top + deviceBox.height * inset.y;
    const perPercent = screenHeight / 100;
    const natural = (region.width / 100) * screenWidth;
    const shape = (region.height * perPercent) / natural;
    const range: [number, number] = [top + deviceBox.height * 0.06, H - bottomMargin];
    // A tall, narrow part is held back by the height of the picture.
    const widest = Math.min(W * 0.94, (range[1] - range[0]) / shape);
    const card = settleCard({
      width: Math.round(Math.min(widest, Math.max(W * 0.72, natural * 1.24))),
      centerY: screenTop + (region.y + region.height / 2) * perPercent,
      widest,
      shape,
      range,
      original: [screenTop + region.y * perPercent - RIM * W, screenTop + (region.y + region.height) * perPercent + RIM * W],
      lines: (region.lines ?? []).map(([from, to]) => [screenTop + from * perPercent, screenTop + to * perPercent]),
      air: perPercent * 0.5,
      reach: H * 0.04,
    });
    // A part that cannot get larger than it already is stays where it is.
    if (card.width > natural * 1.04) {
      crop = {
        x: region.x,
        y: region.y,
        width: region.width,
        height: region.height,
        cardWidth: card.width,
        cardHeight: card.height,
        left: Math.round((W - card.width) / 2),
        top: card.top,
        radius: Math.round(card.width * (region.radius ? region.radius / 100 : 0.045)),
      };
    }
  }

  return {
    layout,
    canvas: { width: W, height: H },
    text: noText ? null : { left: margin, top: textTop, width: W - margin * 2, height: text.height },
    align: layout === "tilt" ? "left" : input.align,
    headlinePx: text.headlinePx,
    headlineLineHeight: text.headlineLineHeight,
    emphasisWhole: text.emphasisWhole,
    subheadlinePx: text.subheadlinePx,
    gapPx: text.gapPx,
    marginPx: margin,
    device: deviceBox,
    crop,
  };
};

/**
 * Lays out a whole set at once. Screens that share a layout also share the
 * headline size and the height of the text box, so nothing jumps on a swipe.
 */
export const layoutSet = (inputs: LayoutInput[], context: LayoutContext, aspects?: Array<number | null | undefined>): ScreenLayout[] => {
  const boxWidth = context.canvasWidth * (1 - SCALES[context.device].margin * 2);
  const groupOf = (layout: LayoutId): LayoutId => (layout === "lift" || layout === "full" || layout === "tilt" ? "hero" : layout);

  const sizes = new Map<LayoutId, number>();
  for (const input of inputs) {
    const group = groupOf(input.layout);
    sizes.set(group, Math.min(sizes.get(group) ?? Number.POSITIVE_INFINITY, headlineSize(input, context, boxWidth)));
  }
  const measured = inputs.map((input) => measureAt(input, context, sizes.get(groupOf(input.layout))!, boxWidth));

  return inputs.map((input, index) => {
    const group = groupOf(input.layout);
    const height = Math.max(...measured.filter((_, other) => groupOf(inputs[other]!.layout) === group).map((entry) => entry.height));
    return place(input, { ...context, imageAspect: aspects?.[index] ?? context.imageAspect }, { ...measured[index]!, height });
  });
};
