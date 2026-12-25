import { readFile, readdir, stat } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { findLocale } from "./core/locales.ts";
import { normalizePlan, type DesignOptions, type SetPlan } from "./core/plan.ts";
import { findStoreSize, STORE_SIZES, type DeviceType, type StoreSize } from "./core/sizes.ts";
import { AUTO_STYLE, STYLE_NAMES } from "./core/styles.ts";
import { FrondFrameError } from "./errors.ts";
import { exists, insidePath, MAX_PICTURES, toAbsolute, writeInside, type Picture } from "./files.ts";
import { updateAdvice } from "./start.ts";

/**
 * A set on disk: one folder with frondframe.json, the screenshots and the
 * pictures made from them. The file is meant to be read and changed by people,
 * and to be kept in version control.
 *
 *   frondframe.json      brief, choices, plan, changes by hand, translations
 *   screenshots/         copies of the screenshots the set is made from
 *   screens/             the finished pictures at the size they were designed at
 *   export/              store-ready pictures, laid out for fastlane
 */

export const PROJECT_FILE = "frondframe.json";
export const SCREENSHOT_FOLDER = "screenshots";
export const SCREEN_FOLDER = "screens";
export const EXPORT_FOLDER = "export";
const MAX_PROJECT_BYTES = 8 * 1024 * 1024;

/** The name of the language a set is written in when nothing else is said. The stores call it en-US. */
export const DEFAULT_LANGUAGE = "en-US";

/** A screen that was changed by hand, for one size. */
export type ScreenEdit = {
  screen: number;
  dimensions: string;
  /** Screen as HTML with <ff-device> and <ff-crop> slots, without the screenshot itself. */
  html: string;
};

export type ProjectData = {
  version: 1;
  brief: string;
  /** Language of the texts in the plan. */
  language: string;
  device: DeviceType;
  /** Size the set is designed at. */
  dimensions: string;
  options: DesignOptions;
  /** Relative to the folder, in the order of the set. */
  screenshots: string[];
  plan: SetPlan | null;
  edits: ScreenEdit[];
  /** Per language: the text as it stands in the set, and its translation. */
  translations: Record<string, Record<string, string>>;
  /** Per language: screenshots of the app in that language, or null to use the normal one. */
  localizedScreenshots: Record<string, Array<string | null>>;
};

export type Project = { folder: string; data: ProjectData };

const text = (max: number) => z.string().max(max);
const DEVICES = ["iphone", "ipad", "android", "android-tablet"] as const;

export const optionsSchema = z.object({
  selectedStyle: z.string().optional(),
  avoidCropping: z.boolean().optional(),
  avoidCovering: z.boolean().optional(),
  noShadows: z.boolean().optional(),
  cleanBackground: z.boolean().optional(),
  noBadges: z.boolean().optional(),
  largeTypography: z.boolean().optional(),
  noText: z.boolean().optional(),
  monochrome: z.boolean().optional(),
});

const dataSchema = z.object({
  version: z.literal(1),
  brief: text(20_000).default(""),
  language: text(60).default(DEFAULT_LANGUAGE),
  device: z.enum(DEVICES),
  dimensions: z.string().refine((value) => findStoreSize(value) !== undefined, "is not a size the stores accept"),
  options: optionsSchema.default({}),
  screenshots: z.array(z.string().min(1)).min(1).max(MAX_PICTURES),
  plan: z.record(z.string(), z.unknown()).nullable().default(null),
  edits: z.array(z.object({ screen: z.number().int().min(1).max(MAX_PICTURES), dimensions: z.string(), html: text(400_000) })).default([]),
  translations: z.record(z.string(), z.record(z.string(), text(2_000))).default({}),
  localizedScreenshots: z.record(z.string(), z.array(z.string().nullable())).default({}),
});

const explain = (error: z.ZodError): string =>
  error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join(".") || "the file"}: ${issue.message}`)
    .join("; ");

export const parseProject = (source: string, name = PROJECT_FILE): ProjectData => {
  let value: unknown;
  try {
    value = JSON.parse(source);
  } catch (error) {
    throw new FrondFrameError("project_unreadable", `${name} is not valid JSON. ${error instanceof Error ? error.message : ""}`.trim(), "Fix the file by hand or go back to an earlier version of it.");
  }
  const version = (value as { version?: unknown } | null)?.version;
  if (typeof version === "number" && version > 1) {
    throw new FrondFrameError("project_too_new", `${name} was made by a newer FrondFrame (format ${version}).`, updateAdvice());
  }
  const parsed = dataSchema.safeParse(value);
  if (!parsed.success) throw new FrondFrameError("project_invalid", `${name} has a problem. ${explain(parsed.error)}`, "Fix the named entry and try again.");
  const { data } = parsed;
  return { ...data, plan: data.plan ? normalizePlan(data.plan, data.screenshots.length) : null };
};

const entriesOf = (value: object): Array<[string, unknown]> =>
  Array.isArray(value)
    ? value.map((entry) => ["", entry])
    : Object.entries(value).flatMap(([key, entry]): Array<[string, unknown]> => (entry === undefined ? [] : [[`${JSON.stringify(key)}: `, entry]]));

const onOneLine = (value: unknown): string => {
  if (typeof value !== "object" || value === null) return JSON.stringify(value);
  const inner = entriesOf(value).map(([key, entry]) => key + onOneLine(entry)).join(", ");
  return Array.isArray(value) ? `[${inner}]` : inner ? `{ ${inner} }` : "{}";
};

const onManyLines = (value: unknown, indent = ""): string => {
  const line = onOneLine(value);
  if (typeof value !== "object" || value === null || (indent && line.length + indent.length <= 150)) return line;
  const inner = entriesOf(value).map(([key, entry]) => `${indent}  ${key}${onManyLines(entry, `${indent}  `)}`).join(",\n");
  return Array.isArray(value) ? `[\n${inner}\n${indent}]` : `{\n${inner}\n${indent}}`;
};

/** Short objects stay on one line, so a plan reads like a table and a small change is a small diff. */
export const formatProject = (data: ProjectData): string => `${onManyLines(data)}\n`;

/** Accepts the folder or the frondframe.json inside it. */
export const projectFolder = (input: string, base?: string): string => {
  const target = toAbsolute(input, base);
  return path.basename(target) === PROJECT_FILE ? path.dirname(target) : target;
};

export const openProject = async (input: string, base?: string): Promise<Project> => {
  const folder = projectFolder(input, base);
  const file = path.join(folder, PROJECT_FILE);
  const details = await stat(file).catch(() => null);
  if (!details?.isFile()) {
    throw new FrondFrameError("project_not_found", `There is no ${PROJECT_FILE} in ${folder}.`, "Give the folder of a set that was made before, or start a new one.");
  }
  if (details.size > MAX_PROJECT_BYTES) throw new FrondFrameError("project_invalid", `${file} is too large to be a project.`, "Go back to an earlier version of it.");
  const data = parseProject(await readFile(file, "utf8"), file);
  const fontFiles = [data.plan?.fonts.displayFile, data.plan?.fonts.textFile].filter((value): value is string => Boolean(value));
  for (const name of [...data.screenshots, ...Object.values(data.localizedScreenshots).flat(), ...fontFiles]) if (name) await insidePath(folder, name);
  return { folder, data };
};

export const saveProject = async ({ folder, data }: Project): Promise<void> => {
  await writeInside(folder, PROJECT_FILE, formatProject(data));
};

const pictureName = (index: number, { file, info }: Picture): string => {
  const stem = path
    .basename(file, path.extname(file))
    .normalize("NFKD")
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/[^\x20-\x7e]/g, "")
    .replace(/^[-\d]*-|^-+|-+$/g, "")
    .toLowerCase()
    .slice(0, 40);
  return `${String(index + 1).padStart(2, "0")}${stem ? `-${stem}` : ""}.${info.type === "jpeg" ? "jpg" : info.type}`;
};

/** Copies pictures into the project and returns their relative paths. */
export const storePictures = async (folder: string, pictures: Picture[], subfolder = SCREENSHOT_FOLDER): Promise<string[]> =>
  Promise.all(
    pictures.map(async (picture, index) => {
      const relative = `${subfolder}/${pictureName(index, picture)}`;
      await writeInside(folder, relative, picture.bytes);
      return relative;
    })
  );

/** A folder that is free to use: the wanted one, or the next number after it. */
export const freeFolder = async (wanted: string): Promise<string> => {
  for (let number = 1; number < 1000; number += 1) {
    const folder = number === 1 ? wanted : `${wanted}-${number}`;
    if (!(await exists(folder))) return folder;
    const names = await readdir(folder).catch(() => null);
    if (names && names.every((name) => name === ".DS_Store")) return folder;
  }
  throw new FrondFrameError("no_free_folder", `${wanted} and the numbers after it are all taken.`, "Name another output folder.");
};

/** Where a new set goes. Nothing that is already there gets touched. */
export const chooseFolder = async (firstPicture: string, out?: string, base?: string): Promise<string> => {
  if (!out?.trim()) return freeFolder(path.join(path.dirname(firstPicture), "frondframe"));
  const wanted = toAbsolute(out, base);
  const details = await stat(wanted).catch(() => null);
  if (!details) return wanted;
  if (!details.isDirectory()) throw new FrondFrameError("not_a_folder", `${wanted} is a file, not a folder.`, "Name a folder for the set.");
  // An older set keeps its folder and the new one goes next to it; a folder with other things in it gets a subfolder.
  return (await exists(path.join(wanted, PROJECT_FILE))) || (await freeFolder(wanted)) === wanted ? freeFolder(wanted) : freeFolder(path.join(wanted, "frondframe"));
};

/** Finds a size by its pixels, its id or its label, such as 1320x2868, 1206 x 2622 or iPad 13". */
export const readSize = (input: string): StoreSize => {
  const value = input.trim().toLowerCase().replace(/\s*[x\u00d7*]\s*(?=\d)/g, "x");
  const plain = (label: string) => label.toLowerCase().replace(/"/g, "");
  const known = findStoreSize(value) ?? STORE_SIZES.find((entry) => entry.id === value || plain(entry.label) === plain(value));
  if (known) return known;
  throw new FrondFrameError("unknown_size", `${input} is not a size the stores accept.`, `Use one of: ${STORE_SIZES.map((entry) => entry.dimensions).join(", ")}.`);
};

/** Finds a style by its name or by a word in it. "minimal" and "brutalist" are close enough. */
export const readStyle = (input: string | undefined): string | undefined => {
  if (!input?.trim()) return undefined;
  const plain = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");
  const wanted = plain(input);
  if (wanted === "auto" || wanted === plain(AUTO_STYLE)) return AUTO_STYLE;
  const names = STYLE_NAMES.filter((name) => name !== AUTO_STYLE);
  const close = (word: string) => word === wanted || (wanted.length >= 4 && word.startsWith(wanted)) || (wanted.length >= 6 && word.slice(0, 6) === wanted.slice(0, 6));
  const style = names.find((name) => plain(name) === wanted) ?? names.find((name) => plain(name).startsWith(wanted)) ?? names.find((name) => name.toLowerCase().split(/[^a-z0-9]+/).some(close));
  if (style) return style;
  throw new FrondFrameError("unknown_style", `There is no style called ${input}.`, `Use one of: ${STYLE_NAMES.join(", ")}. Other wishes belong in the brief.`);
};

/** The saved name of a language, from a name, a store code or a language tag. US English has no entry of its own. */
export const readLanguage = (input: string): string => {
  const value = input.trim();
  if (/^(en|en[-_]us|english|english \(us\)|us english)$/i.test(value)) return DEFAULT_LANGUAGE;
  const locale = findLocale(value);
  if (locale) return locale.name;
  throw new FrondFrameError("unknown_language", `${input} is not a language the stores offer.`, "Use a name or code from the list of languages, such as German or de-DE.");
};

export const languageTag = (language: string): string => findLocale(language)?.tag ?? DEFAULT_LANGUAGE;

/** For people: "English (US)" instead of the code. */
export const languageName = (language: string): string => (language === DEFAULT_LANGUAGE ? "English (US)" : language);
