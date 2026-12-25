import { mkdir, readdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readImageInfo, type ImageInfo } from "./core/png.ts";
import { FrondFrameError } from "./errors.ts";

/** Reading pictures and writing results, with limits. Nothing else in the package touches the disk. */

export const MAX_PICTURES = 10;
export const MAX_PICTURE_BYTES = 25 * 1024 * 1024;
const MAX_SIDE = 8000;
const MIN_WIDTH = 300;

const isMissing = (error: unknown): boolean => {
  const code = (error as { code?: string })?.code;
  return code === "ENOENT" || code === "ENOTDIR";
};

/** Accepts what people paste: quotes, ~ and file:// addresses. */
export const toAbsolute = (input: string, base = process.cwd()): string => {
  let value = input.trim().replace(/^(['"])(.*)\1$/, "$2");
  if (/^file:\/\//i.test(value)) {
    try {
      value = fileURLToPath(value);
    } catch {
      throw new FrondFrameError("bad_path", `"${input}" is not a valid file:// path.`, "Pass a normal file or folder path instead.");
    }
  }
  if (value === "~" || /^~[\\/]/.test(value)) value = path.join(homedir(), value.slice(1));
  return path.resolve(base, value);
};

/** macOS puts a narrow space in the names of its screenshots, and people and models type a normal one. */
const plainName = (name: string): string => name.normalize("NFC").replace(/\s/g, " ").toLowerCase();

const locate = async (file: string): Promise<string> => {
  try {
    await stat(file);
    return file;
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  const folder = path.dirname(file);
  const wanted = plainName(path.basename(file));
  const names = await readdir(folder).catch((): string[] => []);
  const match = names.find((name) => plainName(name) === wanted);
  if (match) return path.join(folder, match);
  throw new FrondFrameError(
    "file_not_found",
    `There is no file or folder at ${file}.`,
    "Check the path. It has to be a file on this computer; a picture pasted into a chat has no path."
  );
};

const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" });

/** Turns files and folders into a list of picture files. A folder gives its pictures in natural order. */
export const listPictures = async (inputs: string[], base?: string): Promise<string[]> => {
  const files: string[] = [];
  for (const input of inputs) {
    if (!input.trim()) continue;
    const found = await locate(toAbsolute(input, base));
    if (!(await stat(found)).isDirectory()) {
      files.push(found);
      continue;
    }
    const names = (await readdir(found)).filter((name) => !name.startsWith(".") && /\.(png|jpe?g|webp)$/i.test(name));
    if (names.length === 0) {
      throw new FrondFrameError("no_pictures", `There are no PNG, JPEG or WebP files in ${found}.`, "Point at the folder that holds the screenshots.");
    }
    files.push(...names.sort(byName.compare).map((name) => path.join(found, name)));
  }
  if (files.length === 0) throw new FrondFrameError("no_pictures", "No screenshots were given.", "Give the paths of one to ten screenshots, or of a folder that holds them.");
  if (files.length > MAX_PICTURES) {
    throw new FrondFrameError(
      "too_many_pictures",
      `These are ${files.length} pictures. A set has ${MAX_PICTURES} at most, like a store page.`,
      "Choose the screens that show the app best and give their paths in the order they should appear."
    );
  }
  return files;
};

export type Picture = { file: string; bytes: Buffer; info: ImageInfo; modified: number };

/** Reads a picture and checks what it really is, whatever its name says. */
export const readPicture = async (file: string): Promise<Picture> => {
  const found = await locate(file);
  const details = await stat(found);
  const name = path.basename(found);
  if (!details.isFile()) throw new FrondFrameError("not_a_picture", `${found} is not a file.`, "Give the path of a PNG, JPEG or WebP file.");
  if (details.size > MAX_PICTURE_BYTES) {
    throw new FrondFrameError("picture_too_large", `${name} is ${Math.round(details.size / 1048576)} MB. The limit is ${MAX_PICTURE_BYTES / 1048576} MB.`, "Save it as PNG or JPEG at the size the device made it.");
  }
  const bytes = await readFile(found);
  const info = readImageInfo(bytes);
  if (!info || info.type === "gif") {
    throw new FrondFrameError("not_a_picture", `${name} is not a PNG, JPEG or WebP picture.`, "Screenshots from a phone or simulator are PNG files. Convert other formats first.");
  }
  if (info.width >= info.height) {
    throw new FrondFrameError("landscape_picture", `${name} is ${info.width} x ${info.height}. Only portrait screenshots work.`, "Take the screenshot with the device held upright.");
  }
  if (info.width < MIN_WIDTH || info.height > MAX_SIDE) {
    throw new FrondFrameError(
      "picture_size",
      `${name} is ${info.width} x ${info.height}. It has to be at least ${MIN_WIDTH} px wide and at most ${MAX_SIDE} px high.`,
      "Use the original screenshot of the device."
    );
  }
  return { file: found, bytes, info, modified: details.mtimeMs };
};

export const isInside = (root: string, target: string): boolean => {
  const relative = path.relative(root, target);
  return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};

const outside = (root: string, target: string) =>
  new FrondFrameError("outside_folder", `${target} is outside of ${root}.`, "Files of a project have to lie inside its folder.");

/** A path from a project file, refused when it leads out of the folder, also through a link. */
export const insidePath = async (root: string, relative: string): Promise<string> => {
  const target = path.resolve(root, relative);
  if (path.isAbsolute(relative) || /^[a-z]:/i.test(relative) || !isInside(root, target)) throw outside(root, relative);
  const realTarget = await realpath(target).catch(() => null);
  // What does not exist yet can't lead anywhere, and writeInside looks again before it creates something.
  if (realTarget && !isInside(await realpath(root), realTarget)) throw outside(root, relative);
  return target;
};

let counter = 0;

/** Writes to a temporary file and moves it into place, so nobody ever sees half a file. */
export const writeInside = async (root: string, relative: string, data: string | Uint8Array): Promise<string> => {
  const target = path.resolve(root, relative);
  if (!isInside(root, target) || target === path.resolve(root)) throw outside(root, relative);
  const folder = path.dirname(target);
  await mkdir(root, { recursive: true });
  // The nearest folder that exists decides where a new one would end up, also through a link.
  let nearest = folder;
  while (!(await exists(nearest))) nearest = path.dirname(nearest);
  const [realRoot, realNearest] = await Promise.all([realpath(root), realpath(nearest)]);
  if (!isInside(realRoot, realNearest)) throw outside(root, relative);
  await mkdir(folder, { recursive: true });

  counter += 1;
  const draft = path.join(folder, `.${path.basename(target)}.${process.pid}-${counter}.tmp`);
  try {
    await writeFile(draft, data, { flag: "wx" });
    for (let attempt = 1; ; attempt += 1) {
      try {
        await rename(draft, target);
        break;
      } catch (error) {
        // Virus scanners and previews on Windows can hold the old file for a moment.
        if (attempt >= 6 || !["EPERM", "EBUSY", "EACCES"].includes((error as { code?: string }).code ?? "")) throw error;
        await new Promise((resolve) => setTimeout(resolve, 40 * attempt));
      }
    }
  } catch (error) {
    await unlink(draft).catch(() => {});
    throw error;
  }
  return target;
};

export const exists = async (file: string): Promise<boolean> => {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
};

/** Removes earlier results of our own that are not part of the new one. Everything else in the folder stays. */
export const removeInside = async (root: string, relative: string, matches: (name: string) => boolean): Promise<void> => {
  const folder = await insidePath(root, relative);
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  await Promise.all(entries.filter((entry) => entry.isFile() && matches(entry.name)).map((entry) => unlink(path.join(folder, entry.name)).catch(() => {})));
};
