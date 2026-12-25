import { readdir } from "node:fs/promises";
import path from "node:path";
import { findLocale } from "./core/locales.ts";
import { findStoreSize, sizesForDevice, STORE_LIMITS, STORE_SIZES, type Store, type StoreSize } from "./core/sizes.ts";
import { FrondFrameError } from "./errors.ts";
import { removeInside, toAbsolute, writeInside } from "./files.ts";
import { DEFAULT_LANGUAGE, EXPORT_FOLDER, languageName, readLanguage, readSize, type Project, type ProjectData } from "./project.ts";
import type { Studio } from "./studio.ts";

/**
 * Store-ready files in the folders that fastlane reads:
 *
 *   screenshots/<locale>/                                   deliver, App Store
 *   metadata/android/<locale>/images/phoneScreenshots/      supply, Google Play
 */

export type ExportFormat = "png" | "jpeg";
export type RenderedGroup = { store: Store; language: string; size: StoreSize; screens: Array<{ screen: number; png: Uint8Array }>; warnings: string[] };
export type ExportInput = {
  sizes?: string[];
  languages?: string[];
  out?: string;
  base?: string;
  /** Output image format. Defaults to "png". Use "jpeg" to keep large photographic sets under store caps. */
  format?: ExportFormat;
  /** JPEG quality from 1 to 100 (default: 88). Ignored for PNG. */
  quality?: number;
  onStep?: (message: string, done: number, total: number) => void;
  onRendered?: (group: RenderedGroup) => Promise<void> | void;
};
export type ExportedGroup = { store: Store; language: string; size: StoreSize; folder: string; files: string[] };
export type ExportResult = { folder: string; groups: ExportedGroup[]; warnings: string[] };

const storeName: Record<Store, string> = { "app-store": "The App Store", "google-play": "Google Play" };
const GOOGLE_PLAY_BYTES = 8 * 1024 * 1024;

/** The size of the design, and for iPhone also the display size that Apple insists on. */
export const defaultSizes = (data: Pick<ProjectData, "device" | "dimensions">): StoreSize[] => {
  const design = findStoreSize(data.dimensions)!;
  const required = data.device === "iphone" ? findStoreSize("1206x2622")! : design;
  return design.label === required.label ? [design] : [design, required];
};

const code = (language: string, store: Store): string | null => {
  if (language === DEFAULT_LANGUAGE) return "en-US";
  const locale = findLocale(language);
  return (store === "app-store" ? locale?.appStore : locale?.googlePlay) ?? null;
};

/** Google Play has a list per kind of screen; a tablet picture belongs in both tablet lists. */
const foldersFor = (size: StoreSize, locale: string): string[] => {
  if (size.store === "app-store") return [`screenshots/${locale}`];
  const images = `metadata/android/${locale}/images`;
  return size.device === "android" ? [`${images}/phoneScreenshots`] : [`${images}/sevenInchScreenshots`, `${images}/tenInchScreenshots`];
};

/** Which lists of a store a size is for. Two sizes with the same answer would be uploaded into the same list. */
const listOf = (size: StoreSize): string => (size.store === "app-store" ? size.label : size.device);

const fileName = (size: StoreSize, screen: number, format: ExportFormat): string =>
  `${size.id}_${String(screen).padStart(2, "0")}.${format === "jpeg" ? "jpg" : "png"}`;

/** Files of ours for the same list. Whatever else is in the folder is left alone. */
const isOwnFile = (name: string, size: StoreSize): boolean => {
  const id = /^(.+)_\d{2}\.(?:png|jpg)$/i.exec(name)?.[1];
  const other = id ? STORE_SIZES.find((entry) => entry.id === id) : undefined;
  return other !== undefined && listOf(other) === listOf(size);
};

export const exportSet = async (studio: Studio, project: Project, input: ExportInput = {}): Promise<ExportResult> => {
  const { data } = project;
  const format: ExportFormat = input.format === "jpeg" ? "jpeg" : "png";
  const quality = Math.min(100, Math.max(1, Math.round(input.quality ?? 88))) / 100;
  const sizes = input.sizes?.length ? [...new Map(input.sizes.map((size) => [readSize(size).id, readSize(size)])).values()] : defaultSizes(data);
  const foreign = sizes.find((size) => size.device !== data.device);
  if (foreign) {
    throw new FrondFrameError(
      "wrong_device",
      `${foreign.dimensions} is a size for ${foreign.label}, and this set is made from screenshots of another device.`,
      `Sizes for this set: ${sizesForDevice(data.device).map((size) => size.dimensions).join(", ")}. For another device, start a set with screenshots from it.`
    );
  }
  sizes.forEach((size, index) => {
    const twin = sizes.slice(0, index).find((other) => listOf(other) === listOf(size));
    if (twin) {
      throw new FrondFrameError(
        "same_display",
        `${twin.dimensions} and ${size.dimensions} go into the same list in the store, so both sets would be shown one after the other.`,
        "Choose one of them, or export twice into different folders."
      );
    }
  });

  const languages = input.languages?.length ? [...new Set(input.languages.map(readLanguage))] : [data.language, ...Object.keys(data.translations)];
  const untranslated = languages.filter((language) => language !== data.language && !data.translations[language]);
  const root = input.out ? toAbsolute(input.out, input.base) : path.join(project.folder, EXPORT_FOLDER);
  const groups: ExportedGroup[] = [];
  const warnings = new Set<string>();
  if (untranslated.length > 0) {
    throw new FrondFrameError("not_translated", `The set is not translated into ${untranslated.map(languageName).join(", ")} yet.`, "Translate it first, or export only the languages it has.");
  }

  const jobs = languages.flatMap((language) => sizes.map((size) => ({ language, size })));
  let done = 0;
  for (const { language, size } of jobs) {
    input.onStep?.(`${size.label}, ${languageName(language)}`, done++, jobs.length);
    const locale = code(language, size.store);
    if (!locale) {
      warnings.add(`${storeName[size.store]} has no listing in ${languageName(language)}, so nothing was exported for it.`);
      continue;
    }
    const { min, max } = STORE_LIMITS[size.store];
    const count = data.screenshots.length;
    if (count > max) warnings.add(`${storeName[size.store]} takes ${max} pictures per list, so screens ${max + 1} to ${count} were left out.`);
    if (count < min) warnings.add(`${storeName[size.store]} asks for at least ${min} pictures, this set has ${count}.`);

    const only = Array.from({ length: Math.min(count, max) }, (_, index) => index + 1);
    const drawn = await studio.render(project, { size, language, only });
    await input.onRendered?.({ store: size.store, language, size, screens: drawn.screens, warnings: drawn.warnings });
    drawn.warnings.forEach((warning) => warnings.add(languages.length > 1 && language !== data.language ? `${language}: ${warning}` : warning));
    const encoded =
      format === "jpeg"
        ? await Promise.all(
            drawn.screens.map(async ({ screen, png }) => ({
              screen,
              bytes: await studio.renderer.jpeg({ bytes: png, info: { type: "png" } }, { maxWidth: size.width, maxHeight: size.height, quality }),
            }))
          )
        : drawn.screens.map(({ screen, png }) => ({ screen, bytes: png }));
    for (const { screen, bytes } of encoded) {
      if (size.store === "google-play" && bytes.length > GOOGLE_PLAY_BYTES) {
        warnings.add(
          `Screen ${screen} at ${size.dimensions} is larger than the 8 MB that Google Play allows.${format === "png" ? " Try --format jpeg or a plainer screenshot." : " Try a lower --quality or a plainer screenshot."}`
        );
      }
    }
    for (const folder of foldersFor(size, locale)) {
      const names = encoded.map(({ screen }) => fileName(size, screen, format));
      await removeInside(root, folder, (name) => isOwnFile(name, size) && !names.includes(name));
      const files = await Promise.all(encoded.map(({ bytes }, index) => writeInside(root, `${folder}/${names[index]}`, bytes)));
      groups.push({ store: size.store, language, size, folder: path.join(root, folder), files });
    }
  }

  for (const folder of new Set(groups.map((group) => group.folder))) {
    const written = new Set(groups.flatMap((group) => group.files));
    const others = (await readdir(folder)).filter((name) => /\.(png|jpe?g)$/i.test(name) && !written.has(path.join(folder, name)));
    const foreignFiles = others.filter((name) => !STORE_SIZES.some((size) => isOwnFile(name, size)));
    if (foreignFiles.length > 0) {
      const names = foreignFiles.slice(0, 4).join(", ");
      warnings.add(`${folder} also holds pictures that are not from FrondFrame (${names}${foreignFiles.length > 4 ? ", …" : ""}). fastlane uploads everything in that folder.`);
    }
  }
  return { folder: root, groups, warnings: [...warnings] };
};
