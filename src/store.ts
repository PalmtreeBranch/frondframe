import { readFile, stat } from "node:fs/promises";
import { FrondFrameError } from "./errors.ts";
import { insidePath, readPicture, removeInside, writeInside, type Picture } from "./files.ts";
import { chooseFolder, openProject, projectFolder, saveProject, SCREENSHOT_FOLDER, storePictures, type Project } from "./project.ts";

/**
 * Storage boundary for Studio. The OSS CLI and MCP server use `FsProjectStore`;
 * hosted deployments can pass a cloud implementation (S3/R2/DB) without forking Studio.
 */
export interface ProjectStore {
  /** Resolves a project location into a canonical queue key. */
  resolveLocation(location: string, base?: string): string;
  /** Chooses a non-colliding folder/namespace for a new project. */
  chooseFolder(firstPicture: string, out?: string, base?: string): Promise<string>;
  /** Loads and validates a project manifest and its asset references. */
  open(location: string, base?: string): Promise<Project>;
  /** Persists the project manifest. */
  save(project: Project): Promise<void>;
  /** Stores input screenshot images and returns their relative asset keys. */
  storePictures(folder: string, pictures: Picture[], subfolder?: string): Promise<string[]>;
  /** Reads a stored screenshot asset by its relative key inside the project. */
  readAsset(folder: string, relativePath: string): Promise<Picture>;
  /** Reads a raw binary asset (such as a custom .woff2/.ttf/.otf font) inside the project. */
  readBytes?(folder: string, relativePath: string): Promise<Uint8Array>;
  /** Returns cache metadata for a stored asset, if supported. */
  statAsset?(folder: string, relativePath: string): Promise<{ mtimeMs: number; size: number } | null>;
  /** Writes a rendered screen PNG inside the project and returns its path or URI. */
  writeOutput(folder: string, relativePath: string, data: Uint8Array): Promise<string>;
  /** Removes stale rendered outputs inside `subfolder` matching `matches`. */
  removeOutputs(folder: string, subfolder: string, matches: (name: string) => boolean): Promise<void>;
}

const MAX_FONT_BYTES = 8 * 1024 * 1024;

/** Default local-filesystem ProjectStore backed by `project.ts` and `files.ts`. */
export class FsProjectStore implements ProjectStore {
  resolveLocation(location: string, base?: string): string {
    return projectFolder(location, base);
  }

  chooseFolder(firstPicture: string, out?: string, base?: string): Promise<string> {
    return chooseFolder(firstPicture, out, base);
  }

  open(location: string, base?: string): Promise<Project> {
    return openProject(location, base);
  }

  save(project: Project): Promise<void> {
    return saveProject(project);
  }

  storePictures(folder: string, pictures: Picture[], subfolder = SCREENSHOT_FOLDER): Promise<string[]> {
    return storePictures(folder, pictures, subfolder);
  }

  async readAsset(folder: string, relativePath: string): Promise<Picture> {
    return readPicture(await insidePath(folder, relativePath));
  }

  async readBytes(folder: string, relativePath: string): Promise<Uint8Array> {
    const file = await insidePath(folder, relativePath);
    const details = await stat(file).catch(() => null);
    if (!details?.isFile()) {
      throw new FrondFrameError("file_not_found", `Font file "${relativePath}" was not found inside the project.`, "Place the file inside the project folder or fix plan.fonts in frondframe.json.");
    }
    if (details.size > MAX_FONT_BYTES) {
      throw new FrondFrameError("file_too_large", `Font file "${relativePath}" is larger than 8 MB.`, "Use a subsetted .woff2 file under 8 MB.");
    }
    return readFile(file);
  }

  async statAsset(folder: string, relativePath: string): Promise<{ mtimeMs: number; size: number } | null> {
    const file = await insidePath(folder, relativePath);
    const details = await stat(file).catch(() => null);
    return details ? { mtimeMs: details.mtimeMs, size: details.size } : null;
  }

  writeOutput(folder: string, relativePath: string, data: Uint8Array): Promise<string> {
    return writeInside(folder, relativePath, data);
  }

  removeOutputs(folder: string, subfolder: string, matches: (name: string) => boolean): Promise<void> {
    return removeInside(folder, subfolder, matches);
  }
}
