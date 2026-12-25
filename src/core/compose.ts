import { contrast, mix, withAlpha } from "./color.ts";
import { findFont } from "./fonts.ts";
import { encodeText } from "./html.ts";
import { MARKER_PADDING, SUBHEADLINE_LINE_HEIGHT, layoutSet, type ScreenLayout } from "./layout.ts";
import { findEmphasisRange, surfaceColors, type BackdropShape, type DesignOptions, type SetPlan, type SurfaceColors } from "./plan.ts";
import { distanceToPath, flattenPath, isInside } from "./shape.ts";
import { type DeviceType } from "./sizes.ts";
import { displayTracking, type TypeSpec } from "./type.ts";

/**
 * Turns a plan into finished designs, without a model.
 *
 * The HTML holds <ff-device>, <ff-crop> and <ff-backdrop> slots, which
 * finishScreen() in finish.ts fills in.
 */

export type SetContext = {
  canvasWidth: number;
  canvasHeight: number;
  device: DeviceType;
  /** Width / height of each uploaded screenshot, where known. */
  imageAspects?: Array<number | null | undefined>;
  options?: DesignOptions;
};

export const headlineType = (plan: SetPlan): TypeSpec => {
  const upper = plan.type.case === "upper";
  return { family: plan.fonts.display, weight: plan.type.weight, tracking: displayTracking(plan.fonts.display, upper), upper };
};

export const layoutPlan = (plan: SetPlan, context: SetContext): ScreenLayout[] =>
  layoutSet(
    plan.screens.map((screen) => ({
      layout: screen.layout,
      headline: screen.headline,
      emphasis: screen.emphasis,
      subheadline: screen.subheadline,
      align: plan.type.align,
      focus: screen.focus,
    })),
    {
      canvasWidth: context.canvasWidth,
      canvasHeight: context.canvasHeight,
      device: context.device,
      headlineType: headlineType(plan),
      textType: { family: plan.fonts.text, weight: 500, tracking: 0 },
      marker: plan.type.emphasis === "marker",
      largeType: context.options?.largeTypography,
      noText: context.options?.noText,
      avoidCropping: context.options?.avoidCropping,
      size: plan.size,
    },
    context.imageAspects
  );

const paint = (plan: SetPlan, shape: BackdropShape): string => {
  const color = plan.palette[shape.color];
  if (shape.kind === "circle") {
    return `<circle cx="${shape.x}" cy="${shape.y}" r="${shape.r}" fill="${color}" fill-opacity="${shape.opacity}"/>`;
  }
  if (shape.kind === "ring") {
    return `<circle cx="${shape.x}" cy="${shape.y}" r="${shape.r}" fill="none" stroke="${color}" stroke-width="${shape.width}" stroke-opacity="${shape.opacity}"/>`;
  }
  return shape.fill
    ? `<path d="${shape.d}" fill="${color}" fill-opacity="${shape.opacity}"/>`
    : `<path d="${shape.d}" fill="none" stroke="${color}" stroke-width="${shape.width}" stroke-linecap="round" stroke-linejoin="round" stroke-opacity="${shape.opacity}"/>`;
};

const covers = (shape: BackdropShape): ((x: number, y: number) => boolean) => {
  if (shape.kind === "path") {
    const rings = flattenPath(shape.d);
    return shape.fill ? (x, y) => isInside(rings, x, y) : (x, y) => distanceToPath(rings, x, y) <= shape.width / 2 + 0.5;
  }
  const reach = (x: number, y: number) => Math.hypot(x - shape.x, y - shape.y);
  return shape.kind === "ring"
    ? (x, y) => Math.abs(reach(x, y) - shape.r) <= shape.width / 2 + 0.5
    : (x, y) => reach(x, y) <= shape.r;
};

/** Fades shapes that would make the words on this screen hard to read, and drops them when fading is not enough. */
const calmBackdrop = (plan: SetPlan, index: number, layout: ScreenLayout): BackdropShape[] => {
  const screen = plan.screens[index];
  const box = layout.text;
  if (!box || !screen || !(screen.headline || screen.subheadline)) return plan.backdrop;
  const colors = surfaceColors(plan, screen.tone);
  const tinted = screen.emphasis && (plan.type.emphasis === "color" || plan.type.emphasis === "italic");
  const unit = 100 / layout.canvas.width;
  const points = Array.from({ length: 77 }, (_, n) => ({
    x: index * 100 + (box.left + (box.width * (n % 11)) / 10) * unit,
    y: (box.top + (box.height * Math.floor(n / 11)) / 6) * unit,
    under: colors.background,
  }));
  const readable = (under: string) =>
    contrast(colors.ink, under) >= 4.5 && contrast(colors.soft, under) >= 3.9 && (!tinted || contrast(colors.accent, under) >= 2.6);

  return plan.backdrop.flatMap((shape): BackdropShape[] => {
    const test = covers(shape);
    const touched = points.filter((point) => test(point.x, point.y));
    if (touched.length === 0) return [shape];
    for (const opacity of [shape.opacity, shape.opacity * 0.6, 0.35, 0.2, 0.12]) {
      if (opacity > shape.opacity) continue;
      const after = touched.map((point) => mix(point.under, plan.palette[shape.color], opacity));
      if (!after.every(readable)) continue;
      touched.forEach((point, at) => (point.under = after[at]!));
      return [{ ...shape, opacity: Number(opacity.toFixed(3)) }];
    }
    return [];
  });
};

/** The part of the set-wide backdrop that belongs to one screen. */
export const renderBackdrop = (plan: SetPlan, index: number, canvasWidth: number, canvasHeight: number, layout?: ScreenLayout): string => {
  const shapes = layout ? calmBackdrop(plan, index, layout) : plan.backdrop;
  if (shapes.length === 0) return "";
  const height = Number(((canvasHeight / canvasWidth) * 100).toFixed(3));
  return (
    `<svg data-ff-backdrop="${index}" aria-hidden="true" viewBox="${index * 100} 0 100 ${height}" preserveAspectRatio="none" ` +
    `style="position:absolute;left:0;top:0;width:100%;height:100%;z-index:0;pointer-events:none">` +
    `${shapes.map((shape) => paint(plan, shape)).join("")}</svg>`
  );
};

const emphasize = (plan: SetPlan, headline: string, emphasis: string, colors: SurfaceColors, whole: boolean): string => {
  const range = emphasis ? findEmphasisRange(headline, emphasis) : null;
  if (!range || plan.type.emphasis === "none") return encodeText(headline);
  const [start, end] = range;
  const split = "-webkit-box-decoration-break:clone;box-decoration-break:clone";
  const styles: Record<string, string> = {
    color: `color:${colors.accent}`,
    // Drawn behind the letters, so the tails of g and y do not break it up.
    underline: `background-image:linear-gradient(${colors.accent},${colors.accent});background-repeat:no-repeat;background-size:100% 0.1em;background-position:0 91%;${split}`,
    // An inline-block has the same height in every font; an inline box would follow the font's own metrics.
    marker: `${whole ? "display:inline-block;line-height:1.08;" : ""}background-color:${colors.marker};color:${colors.onMarker};padding:0 ${MARKER_PADDING}em 0.03em;border-radius:0.12em;${split}`,
    italic: `font-style:italic;color:${colors.accent}`,
  };
  const canSlant = findFont(plan.fonts.display)?.italic;
  const style = plan.type.emphasis === "italic" && !canSlant ? styles.color : styles[plan.type.emphasis];
  const keep = plan.type.emphasis === "marker" && whole ? ' data-ff-keep="true"' : "";
  return (
    encodeText(headline.slice(0, start)) +
    `<span${keep} style="${style}">${encodeText(headline.slice(start, end))}</span>` +
    encodeText(headline.slice(end))
  );
};

export const composeScreen = (plan: SetPlan, index: number, layout: ScreenLayout, options: DesignOptions = {}): string => {
  const screen = plan.screens[index]!;
  const colors = surfaceColors(plan, screen.tone);
  const { width: W, height: H } = layout.canvas;
  const { finish } = plan;

  const glassTint = screen.tone === "deep" ? 0.16 : 0.32;
  const deviceStyle =
    finish === "outline"
      ? `filter:drop-shadow(${Math.round(W * 0.016)}px ${Math.round(W * 0.016)}px 0 ${mix(colors.ink, "#000000", 0.3)})`
      : finish === "glow" && !options.noShadows
        ? `filter:drop-shadow(0 0 ${Math.round(W * 0.06)}px ${withAlpha(colors.accent, 0.45)})`
        : finish === "glass"
          ? `border:${Math.max(4, Math.round(W * 0.012))}px solid ${withAlpha("#ffffff", glassTint)};border-radius:${Math.round(W * 0.135)}px;background:${withAlpha("#ffffff", glassTint * 0.5)};backdrop-filter:blur(${Math.round(W * 0.02)}px);-webkit-backdrop-filter:blur(${Math.round(W * 0.02)}px)${options.noShadows ? "" : `;box-shadow:0 ${Math.round(W * 0.024)}px ${Math.round(W * 0.06)}px ${withAlpha(plan.palette.deep, 0.22)}`}`
          : "";
  const cropStyle =
    finish === "outline"
      ? `border:${Math.round(W * 0.007)}px solid ${colors.ink};box-shadow:${Math.round(W * 0.014)}px ${Math.round(W * 0.014)}px 0 ${colors.ink}`
      : finish === "glow"
        ? `border:${Math.max(2, Math.round(W * 0.002))}px solid ${withAlpha(colors.accent, 0.8)}`
        : finish === "glass"
          ? `border:${Math.max(2, Math.round(W * 0.003))}px solid ${withAlpha("#ffffff", 0.5)};background:${withAlpha("#ffffff", 0.2)};backdrop-filter:blur(${Math.round(W * 0.018)}px);-webkit-backdrop-filter:blur(${Math.round(W * 0.018)}px)`
          : "";
  const backgroundFill =
    options.cleanBackground || finish === "outline" || finish === "flat"
      ? colors.background
      : finish === "glass"
        ? `radial-gradient(circle at 20% 18%, ${withAlpha(colors.accent, 0.34)} 0%, transparent 55%), radial-gradient(circle at 82% 76%, ${withAlpha(mix(colors.accent, colors.ink, 0.25), 0.28)} 0%, transparent 58%), linear-gradient(160deg, ${colors.background} 0%, ${mix(colors.background, colors.accent, 0.22)} 100%)`
        : `linear-gradient(180deg, ${colors.background} 0%, ${mix(colors.background, colors.accent, 0.16)} 100%)`;

  const parts: string[] = [];
  if (plan.backdrop.length > 0) parts.push("<ff-backdrop></ff-backdrop>");

  if (layout.text && (screen.headline || screen.subheadline)) {
    const box = layout.text;
    const headline = screen.headline
      ? `<h1 style="margin:0;font-family:'${plan.fonts.display}';font-weight:${plan.type.weight};font-size:${layout.headlinePx}px;line-height:${layout.headlineLineHeight};letter-spacing:${headlineType(plan).tracking}em;text-wrap:balance${plan.type.case === "upper" ? ";text-transform:uppercase" : ""}">${emphasize(plan, screen.headline, screen.emphasis, colors, layout.emphasisWhole)}</h1>`
      : "";
    const subheadline = screen.subheadline
      ? `<p style="margin:${layout.gapPx}px 0 0;font-family:'${plan.fonts.text}';font-weight:500;font-size:${layout.subheadlinePx}px;line-height:${SUBHEADLINE_LINE_HEIGHT};color:${colors.soft};text-wrap:balance">${encodeText(screen.subheadline)}</p>`
      : "";
    parts.push(
      `<div data-ff-textbox="true" style="position:absolute;left:${box.left}px;top:${box.top}px;width:${box.width}px;height:${box.height}px;z-index:20;text-align:${layout.align}">${headline}${subheadline}</div>`
    );
  }

  parts.push(`<ff-device tone="${screen.frame}"${deviceStyle ? ` style="${deviceStyle}"` : ""}></ff-device>`);
  if (layout.crop) parts.push(`<ff-crop${cropStyle ? ` style="${cropStyle}"` : ""}></ff-crop>`);

  return (
    `<div style="position:relative;overflow:hidden;width:${W}px;height:${H}px;background:${backgroundFill};color:${colors.ink}">\n` +
    parts.map((part) => `  ${part}`).join("\n") +
    `\n</div>`
  );
};
