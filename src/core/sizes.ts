/**
 * Screenshot sizes accepted by the stores, portrait only.
 *
 * Checked on 22 December 2026 against
 * https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications
 * https://support.google.com/googleplay/android-developer/answer/9866151
 *
 * Neither store accepts an alpha channel, see png.ts.
 */

export type DeviceType = "iphone" | "ipad" | "android" | "android-tablet";
export type Store = "app-store" | "google-play";

export type StoreSize = {
  id: string;
  store: Store;
  device: DeviceType;
  /** Shown to people, e.g. `iPhone 6.9"`. */
  label: string;
  width: number;
  height: number;
  /** `1320x2868`. Unique, so a saved project only needs this string. */
  dimensions: string;
  /** The one to design at when nothing else is chosen for this device. */
  primary?: boolean;
  note?: string;
};

const size = (
  store: Store,
  device: DeviceType,
  label: string,
  width: number,
  height: number,
  extra: Pick<StoreSize, "primary" | "note"> = {}
): StoreSize => ({
  id: `${device}-${width}x${height}`,
  store,
  device,
  label,
  width,
  height,
  dimensions: `${width}x${height}`,
  ...extra,
});

export const STORE_SIZES: readonly StoreSize[] = [
  size("app-store", "iphone", 'iPhone 6.9"', 1320, 2868, { primary: true }),
  size("app-store", "iphone", 'iPhone 6.9"', 1290, 2796),
  size("app-store", "iphone", 'iPhone 6.9"', 1260, 2736),
  size("app-store", "iphone", 'iPhone 6.5"', 1284, 2778),
  size("app-store", "iphone", 'iPhone 6.5"', 1242, 2688),
  size("app-store", "iphone", 'iPhone 6.3"', 1206, 2622, { note: "Apple asks for at least one at this display size." }),
  size("app-store", "iphone", 'iPhone 6.3"', 1179, 2556, { note: "Apple asks for at least one at this display size." }),
  size("app-store", "ipad", 'iPad 13"', 2064, 2752, { primary: true, note: "Required if the app runs on iPad." }),
  size("app-store", "ipad", 'iPad 13"', 2048, 2732, { note: "Required if the app runs on iPad." }),
  size("google-play", "android", "Android phone 9:16", 1080, 1920, {
    primary: true,
    note: "Google Play wants four or more at this ratio before it promotes an app.",
  }),
  size("google-play", "android", "Android phone 9:20", 1080, 2400),
  size("google-play", "android-tablet", "Android tablet", 1440, 2560, { primary: true }),
];

export const DEFAULT_DIMENSIONS = "1320x2868";

/** Limits per store and display size. */
export const STORE_LIMITS: Record<Store, { min: number; max: number }> = {
  "app-store": { min: 1, max: 10 },
  "google-play": { min: 2, max: 8 },
};

export const isTablet = (device: DeviceType): boolean => device === "ipad" || device === "android-tablet";

export const deviceNoun = (device: DeviceType): "phone" | "tablet" => (isTablet(device) ? "tablet" : "phone");

export const findStoreSize = (dimensions: string | null | undefined): StoreSize | undefined =>
  STORE_SIZES.find((entry) => entry.dimensions === dimensions);

export const sizesForDevice = (device: DeviceType): StoreSize[] =>
  STORE_SIZES.filter((entry) => entry.device === device);

export const primarySize = (device: DeviceType): StoreSize =>
  STORE_SIZES.find((entry) => entry.device === device && entry.primary) ?? STORE_SIZES[0]!;

/** Portrait pixel sizes that real iPhones and iPads produce. */
const IPHONE_CAPTURES = new Set([
  "1320x2868", "1290x2796", "1260x2736", "1284x2778", "1242x2688", "1206x2622", "1179x2556",
  "1170x2532", "1125x2436", "828x1792", "1242x2208", "1080x2340", "750x1334", "640x1136",
]);
const IPAD_CAPTURES = new Set([
  "2064x2752", "2048x2732", "1668x2420", "1668x2388", "1668x2224", "1640x2360", "1620x2160", "1536x2048",
  "1488x2266", "1512x2316",
]);
const ANDROID_WIDTHS = new Set([720, 1008, 1080, 1096, 1200, 1220, 1280, 1344, 1440]);

/** Guesses the device from the pixel size of an uploaded screenshot. */
export const detectDevice = (width: number, height: number): DeviceType => {
  const short = Math.min(width, height);
  const long = Math.max(width, height);
  if (!(short > 0) || !Number.isFinite(long)) return "iphone";
  const key = `${short}x${long}`;
  if (IPHONE_CAPTURES.has(key)) return "iphone";
  if (IPAD_CAPTURES.has(key)) return "ipad";
  const ratio = short / long;
  if (ratio >= 0.7) return "ipad";
  if (ratio >= 0.59) return "android-tablet";
  return ANDROID_WIDTHS.has(short) ? "android" : "iphone";
};

export type ParsedSize = Pick<StoreSize, "dimensions" | "width" | "height" | "device" | "store" | "label">;

/** Always returns a supported size; anything unknown becomes the closest one for that device. */
export const resolveSize = (dimensions: string | null | undefined): ParsedSize => {
  const known = findStoreSize(dimensions);
  if (known) return known;
  const match = /^(\d{2,5})x(\d{2,5})$/i.exec((dimensions ?? "").trim());
  if (!match) return findStoreSize(DEFAULT_DIMENSIONS)!;
  const width = Number(match[1]);
  const height = Number(match[2]);
  const candidates = sizesForDevice(detectDevice(width, height));
  const distance = (entry: StoreSize) =>
    Math.abs(entry.width - width) / entry.width + Math.abs(entry.height - height) / entry.height;
  return candidates.reduce((best, entry) => (distance(entry) < distance(best) ? entry : best));
};
