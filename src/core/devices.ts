import { type DeviceType } from "./sizes.ts";

/**
 * Device frames. The model never draws a device: it writes an <ff-device> slot
 * and this file fills it in, so the hardware is identical on every screen.
 *
 * Every inner measure is a percentage of the frame, taken from the real
 * products, so a frame can be resized by changing its width alone.
 */

export const DEVICE_FRAME_ATTR = "data-ff-device-frame";

export type FrameTone = "black" | "silver";

type Geometry = {
  /** Body edge to screen edge, as a share of the body width. */
  bezel: number;
  /** The metal band, part of the bezel. */
  band: number;
  screenRadius: number;
  /** Width / height of the screen when the screenshot does not say. */
  aspect: number;
  /** Screenshots outside this range are cropped from the bottom instead. */
  aspectRange: [number, number];
};

const GEOMETRY: Record<DeviceType, Geometry> = {
  iphone: { bezel: 0.037, band: 0.0125, screenRadius: 0.141, aspect: 1206 / 2622, aspectRange: [0.44, 0.5] },
  android: { bezel: 0.04, band: 0.011, screenRadius: 0.1, aspect: 1080 / 2400, aspectRange: [0.42, 0.5625] },
  ipad: { bezel: 0.039, band: 0.006, screenRadius: 0.027, aspect: 3 / 4, aspectRange: [0.65, 0.78] },
  "android-tablet": { bezel: 0.04, band: 0.006, screenRadius: 0.022, aspect: 10 / 16, aspectRange: [0.55, 0.78] },
};

export const screenAspect = (device: DeviceType, imageAspect?: number | null): number => {
  const { aspect, aspectRange } = GEOMETRY[device];
  if (!imageAspect || !Number.isFinite(imageAspect) || imageAspect <= 0) return aspect;
  return Math.min(aspectRange[1], Math.max(aspectRange[0], imageAspect));
};

/** Height of the whole device for a width of 1. */
export const frameHeightRatio = (device: DeviceType, imageAspect?: number | null): number => {
  const { bezel } = GEOMETRY[device];
  return (1 - bezel * 2) / screenAspect(device, imageAspect) + bezel * 2;
};

/** Where the screen sits inside the device, as shares of the device width and height. */
export const screenInset = (device: DeviceType, imageAspect?: number | null) => {
  const { bezel } = GEOMETRY[device];
  return { x: bezel, y: bezel / frameHeightRatio(device, imageAspect), width: 1 - bezel * 2 };
};

const pct = (value: number): string => `${Number((value * 100).toFixed(3))}%`;

const TONES: Record<FrameTone, { band: string; edge: string; button: string }> = {
  black: { band: "#2b2c2e", edge: "rgba(255,255,255,0.22)", button: "#1f2022" },
  silver: { band: "#d9dadb", edge: "rgba(255,255,255,0.9)", button: "#bfc1c3" },
};

const escapeUrl = (url: string): string => url.replace(/&(?!amp;)/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

export type FrameOptions = {
  device: DeviceType;
  /** Width of the whole device in canvas pixels. */
  width: number;
  imageUrl: string;
  /** Width / height of the screenshot. */
  imageAspect?: number | null;
  tone?: FrameTone;
  shadow?: boolean;
  /** Draws a frosted glass halo around the device, matching its exact corner radius. */
  glass?: boolean;
  /** Attributes and styles carried over from the slot, already escaped. */
  extraAttrs?: string;
  extraStyle?: string;
};

export const buildDeviceFrame = ({
  device,
  width,
  imageUrl,
  imageAspect,
  tone = "black",
  shadow = true,
  glass = false,
  extraAttrs = "",
  extraStyle = "",
}: FrameOptions): string => {
  const geometry = GEOMETRY[device];
  const height = frameHeightRatio(device, imageAspect);
  const screenWidth = 1 - geometry.bezel * 2;
  const screenHeight = height - geometry.bezel * 2;
  const bodyRadius = geometry.screenRadius + geometry.bezel;
  const colors = TONES[tone];
  const layer = (inset: number, radius: number) => {
    const layerWidth = 1 - inset * 2;
    const layerHeight = height - inset * 2;
    return (
      `position:absolute;left:${pct(inset)};right:${pct(inset)};top:${pct(inset / height)};bottom:${pct(inset / height)};` +
      `border-radius:${pct(radius / layerWidth)} / ${pct(radius / layerHeight)}`
    );
  };
  const px = (share: number) => `${Math.max(1, Math.round(width * share))}px`;

  const haloStyle = glass
    ? `<div data-ff-glass-halo="true" style="${layer(-0.032, bodyRadius + 0.032)};background:rgba(255,255,255,0.18);border:${px(0.004)} solid rgba(255,255,255,0.48);backdrop-filter:blur(${px(0.024)});-webkit-backdrop-filter:blur(${px(0.024)})${shadow ? `;box-shadow:0 ${px(0.02)} ${px(0.06)} rgba(0,0,0,0.18)` : ""}"></div>`
    : "";

  const button = (side: "left" | "right", top: number, length: number) =>
    `<div style="position:absolute;${side}:${pct(-0.0055)};top:${pct(top)};width:${pct(0.012)};height:${pct(length)};background:${colors.button};border-radius:${px(0.004)}"></div>`;
  const buttons =
    device === "iphone"
      ? button("left", 0.176, 0.031) + button("left", 0.24, 0.062) + button("left", 0.318, 0.062) + button("right", 0.27, 0.1)
      : device === "android"
        ? button("right", 0.235, 0.05) + button("right", 0.31, 0.1)
        : "";

  const onScreen = (attr: string, w: number, h: number, top: number) =>
    `<div ${attr}="true" style="position:absolute;left:${pct((1 - w) / 2)};top:${pct((top * screenWidth) / screenHeight)};width:${pct(w)};height:${pct((h * screenWidth) / screenHeight)};background:#000;border-radius:999px"></div>`;
  // Large enough to cover the island that iPhone captures already contain.
  const sensor =
    device === "iphone"
      ? onScreen("data-ff-dynamic-island", 0.325, 0.0985, 0.028)
      : device === "android"
        ? onScreen("data-ff-android-camera", 0.047, 0.047, 0.026)
        : "";

  const shadowStyle = shadow
    ? `;box-shadow:0 ${px(0.012)} ${px(0.03)} rgba(0,0,0,0.18),0 ${px(0.05)} ${px(0.1)} -${px(0.02)} rgba(0,0,0,0.38)`
    : "";

  const style =
    `position:relative;flex:none;width:${Math.round(width)}px;max-width:none;aspect-ratio:${Number((1 / height).toFixed(5))}` +
    (extraStyle ? `;${extraStyle}` : "");

  return (
    `<div ${DEVICE_FRAME_ATTR}="${device}" data-ff-tone="${tone}" data-ff-shadow="${shadow ? "on" : "off"}"${glass ? ' data-ff-glass="on"' : ""}${extraAttrs ? ` ${extraAttrs}` : ""} style="${style}">` +
    haloStyle +
    buttons +
    `<div style="${layer(0, bodyRadius)};background:${colors.band}${shadowStyle}"></div>` +
    `<div style="${layer(geometry.band * 0.22, bodyRadius - geometry.band * 0.22)};border:${px(0.0018)} solid ${colors.edge}"></div>` +
    `<div style="${layer(geometry.band, bodyRadius - geometry.band)};background:#050506"></div>` +
    `<div data-ff-screen="true" style="${layer(geometry.bezel, geometry.screenRadius)};overflow:hidden;background:#000">` +
    `<img src="${escapeUrl(imageUrl)}" alt="" style="position:absolute;left:0;top:0;width:100%;height:100%;max-width:none;object-fit:cover;object-position:top">` +
    sensor +
    `</div></div>`
  );
};

export type CropRegion = { x: number; y: number; width: number; height: number };

/** Keeps a region (percent of the screenshot) inside the picture and big enough to read. */
export const clampRegion = (region: CropRegion): CropRegion => {
  const bounded = (value: number, min: number, max: number) =>
    Number(Math.min(max, Math.max(min, Number.isFinite(value) ? value : min)).toFixed(2));
  const width = bounded(region.width, 12, 100);
  const height = bounded(region.height, 3, 60);
  return { width, height, x: bounded(region.x, 0, 100 - width), y: bounded(region.y, 0, 100 - height) };
};

export type CropOptions = {
  region: CropRegion;
  width: number;
  imageUrl: string;
  imageAspect: number;
  radius: number;
  shadow?: boolean;
  extraAttrs?: string;
  extraStyle?: string;
};

/** A real piece of the screenshot, enlarged. */
export const buildCrop = ({
  region,
  width,
  imageUrl,
  imageAspect,
  radius,
  shadow = true,
  extraAttrs = "",
  extraStyle = "",
}: CropOptions): string => {
  const { x, y, width: w, height: h } = clampRegion(region);
  const aspect = (w * imageAspect) / h;
  const shadowStyle = shadow
    ? `box-shadow:0 ${Math.round(width * 0.008)}px ${Math.round(width * 0.02)}px rgba(0,0,0,0.14),0 ${Math.round(width * 0.03)}px ${Math.round(width * 0.07)}px rgba(0,0,0,0.24)`
    : "";
  const style = [
    "position:relative",
    "flex:none",
    "overflow:hidden",
    `width:${Math.round(width)}px`,
    "max-width:none",
    `aspect-ratio:${Number(aspect.toFixed(4))}`,
    `border-radius:${Math.round(radius)}px`,
    shadowStyle,
    extraStyle,
  ]
    .filter(Boolean)
    .join(";");
  const share = (value: number) => `${Number(value.toFixed(3))}%`;
  return (
    `<div data-ff-crop="${x},${y},${w},${h}"${extraAttrs ? ` ${extraAttrs}` : ""} style="${style}">` +
    `<img src="${escapeUrl(imageUrl)}" alt="" style="position:absolute;max-width:none;height:auto;width:${share(10000 / w)};left:${share((-x / w) * 100)};top:${share((-y / h) * 100)}">` +
    `</div>`
  );
};
