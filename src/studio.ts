import { finishEdit, foldScreen } from "./core/finish.ts";
import { extractJson } from "./core/json.ts";
import { mergePlan, normalizePlan, type DesignOptions } from "./core/plan.ts";
import { deviceNoun, detectDevice, findStoreSize, primarySize, type DeviceType, type StoreSize } from "./core/sizes.ts";
import { FrondFrameError } from "./errors.ts";
import { listPictures, readPicture, type Picture } from "./files.ts";
import {
  DEFAULT_LANGUAGE,
  languageName,
  languageTag,
  readLanguage,
  readSize,
  SCREEN_FOLDER,
  SCREENSHOT_FOLDER,
  type Project,
  type ProjectData,
} from "./project.ts";
import { Renderer } from "./render.ts";
import { buildSet, claimNotes, editSize, planNotes, planOf, textsOf, translateSet, translationNotes, type BuiltScreen, type Material, type SetText } from "./set.ts";
import { FsProjectStore, type ProjectStore } from "./store.ts";

/** Everything that can be done with a set. The MCP server and the command line are both thin layers on top of this. */

export type CreateInput = {
  /** Files, or folders with pictures in them, in the order of the set. */
  screenshots: string[];
  brief?: string;
  device?: DeviceType;
  dimensions?: string;
  options?: DesignOptions;
  /** Language the texts will be written in. */
  language?: string;
  /** Folder of the new project. */
  out?: string;
  /** What relative paths are relative to. */
  base?: string;
};

export type DrawnScreen = { screen: number; png: Uint8Array; file: string };
export type Drawing = { size: StoreSize; language: string; screens: DrawnScreen[]; warnings: string[] };

export type DrawInput = {
  size?: StoreSize;
  language?: string;
  /** Screens by number. All of them when left out. */
  only?: number[];
};

export type PlanChange = {
  /** For mergePlan: only what becomes different. */
  changes?: unknown;
  options?: DesignOptions;
  /** Current screen numbers in their new order. What is left out is removed. */
  order?: number[];
  brief?: string;
};

export type ScreenSource = { html: string; size: StoreSize; byHand: boolean };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const deviceName: Record<DeviceType, string> = { iphone: "iPhone", ipad: "iPad", android: "Android phone", "android-tablet": "Android tablet" };

/** Some assistants refuse answers over 1 MB, and pictures travel as text that is a third larger. */
const MODEL_IMAGE_BYTES = 700_000;
const DEFAULT_MAX_MATERIAL_BYTES = 256 * 1024 * 1024;

/** `03.png`, but not a file somebody else put there. */
const isScreenFile = (name: string): boolean => /^\d{2}\.png$/.test(name);
const screenFile = (screen: number): string => `${String(screen).padStart(2, "0")}.png`;

export type StudioOptions = {
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
  /** Closes the browser after this many milliseconds without work. 0 keeps it open until close(). */
  idleMs?: number;
  renderer?: Renderer;
  /** Storage backend for projects and rendered outputs. Defaults to `FsProjectStore`. */
  store?: ProjectStore;
  /** Maximum cached screenshot bytes kept in memory. Defaults to 256 MB. */
  maxMaterialBytes?: number;
};

export class Studio {
  readonly renderer: Renderer;
  readonly store: ProjectStore;
  readonly #maxMaterialBytes: number;
  readonly #material = new Map<string, { promise: Promise<Material>; bytes: number }>();
  #materialBytes = 0;
  readonly #queues = new Map<string, Promise<unknown>>();

  constructor({ env = process.env, log = () => {}, idleMs = 0, renderer, store, maxMaterialBytes = DEFAULT_MAX_MATERIAL_BYTES }: StudioOptions = {}) {
    this.renderer = renderer ?? new Renderer({ env, log, idleMs });
    this.store = store ?? new FsProjectStore();
    this.#maxMaterialBytes = Math.max(1, maxMaterialBytes);
  }

  close(): Promise<void> {
    return this.renderer.close();
  }

  /** Opens a project and lets no other work on it start before this is done. */
  async within<T>(input: string, run: (project: Project) => Promise<T>, base?: string): Promise<T> {
    const folder = this.store.resolveLocation(input, base);
    const before = this.#queues.get(folder) ?? Promise.resolve();
    const work = before.catch(() => {}).then(async () => run(await this.store.open(folder)));
    this.#queues.set(folder, work);
    try {
      return await work;
    } finally {
      if (this.#queues.get(folder) === work) this.#queues.delete(folder);
    }
  }

  /** Starts a project: checks the screenshots, copies them and writes frondframe.json. */
  async create(input: CreateInput): Promise<{ project: Project; warnings: string[] }> {
    const files = await listPictures(input.screenshots, input.base);
    const pictures = await Promise.all(files.map(readPicture));
    const first = pictures[0]!.info;
    const device = input.device ?? (input.dimensions ? readSize(input.dimensions).device : detectDevice(first.width, first.height));
    const size = input.dimensions ? readSize(input.dimensions) : primarySize(device);
    if (size.device !== device) {
      throw new FrondFrameError("size_mismatch", `${size.dimensions} is a size for ${deviceName[size.device]}, not for ${deviceName[device]}.`, "Leave the size out, or choose one that belongs to the device.");
    }
    const language = input.language ? readLanguage(input.language) : DEFAULT_LANGUAGE;
    const folder = await this.store.chooseFolder(files[0]!, input.out, input.base);
    const project: Project = {
      folder,
      data: {
        version: 1,
        brief: (input.brief ?? "").trim(),
        language,
        device,
        dimensions: size.dimensions,
        options: input.options ?? {},
        screenshots: await this.store.storePictures(folder, pictures),
        plan: null,
        edits: [],
        translations: {},
        localizedScreenshots: {},
      },
    };
    await this.store.save(project);
    return { project, warnings: pictureNotes(pictures, device, size) };
  }

  /** Smaller JPEG copies of the screenshots, for a model to look at. */
  async modelImages({ folder, data }: Project): Promise<Buffer[]> {
    const count = data.screenshots.length;
    const side = count <= 3 ? 1280 : count <= 6 ? 1080 : 860;
    const material = await this.#materialOf({ folder, data });
    return Promise.all(material.map(({ picture }) => this.renderer.jpeg(picture, { maxWidth: side, maxHeight: side, maxBytes: Math.floor(MODEL_IMAGE_BYTES / count) })));
  }

  /** Takes a plan, as an object or as the text of a model. Changes made by hand belong to the old plan and go. */
  async setPlan(project: Project, input: unknown, language?: string): Promise<string[]> {
    const { data } = project;
    const written = language ? readLanguage(language) : data.language;
    const raw = typeof input === "string" ? extractJson(input) : input;
    const source = isRecord(raw) && isRecord(raw.plan) ? raw.plan : raw;
    if (!isRecord(source) || !Array.isArray(source.screens) || source.screens.length === 0) {
      throw new FrondFrameError("bad_plan", 'The plan has no list called "screens".', "Send the JSON object that the planning instructions describe, with one entry in screens per screenshot.");
    }
    const plan = normalizePlan(source, data.screenshots.length);
    const dropped = data.edits.length > 0 ? ["The set had changes by hand. They belonged to the old plan and are gone."] : [];
    const languageChanged = written !== data.language && Object.keys(data.translations).some((lang) => lang !== written);
    const staleTranslations = languageChanged ? ["The source language changed. Review existing translations or translate them again."] : [];
    data.plan = plan;
    data.edits = [];
    data.language = written;
    delete data.translations[written];
    delete data.localizedScreenshots[written];
    await this.store.save(project);
    return [...planNotes(source, plan), ...dropped, ...staleTranslations];
  }

  /**
   * Changes part of the plan, the choices or the order. Screens that were changed
   * by hand keep their own version; `stale` lists them when the plan moved on.
   */
  async changePlan(project: Project, { changes, options, order, brief }: PlanChange): Promise<{ notes: string[]; stale: number[] }> {
    const { data } = project;
    const before = planOf(data);
    const notes: string[] = [];
    if (changes !== undefined) {
      const source = typeof changes === "string" ? extractJson(changes) : changes;
      if (!isRecord(source)) throw new FrondFrameError("bad_plan", "The changes are not a JSON object.", 'Send only what becomes different, such as {"palette":{"accent":"#3355ff"}}.');
      const entries: unknown[] = Array.isArray(source.screens) ? source.screens : [];
      const unknown = entries.filter((entry) => !isRecord(entry) || !Number.isInteger(Number(entry.screen)) || !before.screens[Number(entry.screen) - 1]);
      if (unknown.length > 0) {
        throw new FrondFrameError("bad_plan", `Every entry in screens needs "screen", a number from 1 to ${before.screens.length}.`, 'For example {"screens":[{"screen":2,"headline":"New words"}]}.');
      }
      data.plan = mergePlan(before, source);
      const full = { ...source, screens: before.screens.map((screen, index) => ({ ...screen, ...(entries.find((entry) => isRecord(entry) && Number(entry.screen) === index + 1) as object | undefined) })) };
      notes.push(...planNotes(full, data.plan));
    }
    if (options) data.options = Object.fromEntries(Object.entries({ ...data.options, ...options }).filter(([, value]) => value !== undefined && value !== false && value !== ""));
    if (brief?.trim()) data.brief = brief.trim();
    if (order) reorder(data, order);

    const moved = JSON.stringify(before) !== JSON.stringify(data.plan);
    await this.store.save(project);
    return { notes, stale: moved ? [...new Set(data.edits.map((edit) => edit.screen))].sort((one, other) => one - other) : [] };
  }

  /** The HTML of one screen, with slots in place of the screenshot, for somebody to change. */
  async readScreen(project: Project, screen: number, size = findStoreSize(project.data.dimensions)!): Promise<ScreenSource> {
    const target = editSize(project.data, size);
    const built = await this.#builtScreen(project, screen, target);
    return { html: foldScreen(built.html).html, size: target, byHand: built.byHand };
  }

  /** Takes the changed HTML of one screen, or null to go back to the plan. */
  async writeScreen(project: Project, screen: number, html: string | null, size = findStoreSize(project.data.dimensions)!): Promise<void> {
    const { data } = project;
    const target = editSize(data, size);
    const others = data.edits.filter((edit) => edit.screen !== screen || edit.dimensions !== target.dimensions);
    if (html === null) {
      this.#checkScreen(data, screen);
      data.edits = others;
    } else {
      const built = await this.#builtScreen(project, screen, target);
      const material = (await this.#materialOf(project))[screen - 1]!;
      const finished = finishEdit(html, built.html, {
        device: data.device,
        canvasWidth: target.width,
        canvasHeight: target.height,
        imageUrl: material.url,
        imageAspect: material.aspect,
        options: data.options,
      });
      if (finished.fatal.includes("empty")) throw new FrondFrameError("bad_html", "No picture was found in the HTML.", "Send the complete HTML of the screen, starting with its outer <div>.");
      if (finished.fatal.length > 0) throw new FrondFrameError("device_missing", "The screen lost its device.", "Keep the <ff-device> element. To move or resize it, change its left, top, width or rotate.");
      data.edits = [...others, { screen, dimensions: target.dimensions, html: foldScreen(finished.html).html }].sort((one, other) => one.screen - other.screen);
    }
    await this.store.save(project);
  }

  /** The words of the set, each once, with the room a translation has. */
  async texts(project: Project): Promise<SetText[]> {
    const { data } = project;
    const sizes = [data.dimensions, ...data.edits.map((edit) => edit.dimensions)];
    const screens = await Promise.all([...new Set(sizes)].map(async (size) => (await this.#built(project, findStoreSize(size)!)).screens));
    return textsOf(screens.flat());
  }

  /** Saves a translation. Keys are ids from texts(), or the original words themselves. */
  async translate(project: Project, language: string, translations: Record<string, string>, screenshots: Record<string, string> = {}, base?: string): Promise<string[]> {
    const { data, folder } = project;
    const name = readLanguage(language);
    if (name === data.language) throw new FrondFrameError("same_language", `The set is written in ${languageName(name)}.`, "Change its words through the plan, or choose another language.");
    const texts = await this.texts(project);
    if (texts.length === 0) throw new FrondFrameError("no_texts", "This set has no words to translate.", "Export it for more languages as it is.");
    const plain = (value: string) => value.replace(/<\/?\d+\s*\/?>/g, "").replace(/\s+/g, " ").trim();
    const notes: string[] = [];
    const found: Record<string, string> = {};
    const unknown: string[] = [];
    for (const [key, value] of Object.entries(translations)) {
      const text = texts.find((entry) => entry.id === key || entry.text === key) ?? texts.find((entry) => plain(entry.text) === plain(key));
      if (!text) unknown.push(key);
      else if (value.trim()) {
        found[text.text] = value.trim();
        notes.push(...translationNotes(text, value));
      }
    }
    if (Object.keys(found).length === 0) {
      throw new FrondFrameError("unknown_texts", "None of the keys belongs to a text of this set.", `Read the texts again, the set may have changed. The current ids are: ${texts.map((entry) => entry.id).join(", ")}.`);
    }
    if (unknown.length > 0) notes.push(`These keys belong to no text of the set and were left out: ${unknown.map((key) => key.slice(0, 60)).join(", ")}.`);
    data.translations[name] = { ...data.translations[name], ...found };

    const pictures = await Promise.all(
      Object.entries(screenshots).map(async ([number, file]): Promise<[number, Picture]> => {
        const screen = Number(number);
        this.#checkScreen(data, screen);
        return [screen, await readPicture((await listPictures([file], base))[0]!)];
      })
    );
    if (pictures.length > 0) {
      const originals = await this.#materialOf(project);
      const localized = data.screenshots.map((_, index) => data.localizedScreenshots[name]?.[index] ?? null);
      for (const [screen, picture] of pictures) {
        const stored = await this.store.storePictures(folder, [picture], `${SCREENSHOT_FOLDER}/${languageTag(name)}/${String(screen).padStart(2, "0")}`);
        localized[screen - 1] = stored[0]!;
        if (Math.abs(picture.info.width / picture.info.height / originals[screen - 1]!.aspect - 1) > 0.03) {
          notes.push(`The ${name} screenshot for screen ${screen} has another shape than the original. It gets cropped at the edges.`);
        }
      }
      data.localizedScreenshots[name] = localized;
    }
    await this.store.save(project);
    return notes;
  }

  /** Saves already-rendered screen PNGs into the project's screens/ folder. */
  async saveDrawing(project: Project, language: string, screens: Array<{ screen: number; png: Uint8Array }>): Promise<DrawnScreen[]> {
    const { data, folder } = project;
    const target = language === data.language ? SCREEN_FOLDER : `${SCREEN_FOLDER}/${languageTag(language)}`;
    const files = await Promise.all(screens.map(({ screen, png }) => this.store.writeOutput(folder, `${target}/${screenFile(screen)}`, png)));
    await this.store.removeOutputs(folder, target, (name) => isScreenFile(name) && Number(name.slice(0, 2)) > data.screenshots.length);
    return screens.map((entry, index) => ({ ...entry, file: files[index]! }));
  }

  /** Draws the set at the size it was designed at and saves the pictures in the project. */
  async draw(project: Project, { language = project.data.language, only }: DrawInput = {}): Promise<Drawing> {
    const { data } = project;
    const size = findStoreSize(data.dimensions)!;
    only?.forEach((screen) => this.#checkScreen(data, screen));
    const { screens, warnings } = await this.render(project, { size, language, only });
    const saved = await this.saveDrawing(project, language, screens);
    return { size, language, screens: saved, warnings };
  }

  /** Draws without saving. */
  async render(project: Project, { size = findStoreSize(project.data.dimensions)!, language = project.data.language, only }: DrawInput = {}) {
    const { data } = project;
    const built = await this.#built(project, size, language);
    const chosen = built.screens.filter((screen) => !only || only.includes(screen.screen));
    const customFonts = await this.#customFonts(project);
    const results = await Promise.all(
      chosen.map(({ html, canvasWidth, canvasHeight, scale }) =>
        this.renderer.render({
          html,
          width: size.width,
          height: size.height,
          canvasWidth,
          canvasHeight,
          scale,
          locale: language === DEFAULT_LANGUAGE ? null : language,
          ...(customFonts.length > 0 ? { customFonts } : {}),
        })
      )
    );
    const warnings = [...built.warnings];
    const fonts = new Set(results.flatMap(({ report }) => report.missingFonts));
    if (fonts.size > 0) {
      warnings.push(`These fonts could not be loaded from Google Fonts: ${[...fonts].join(", ")}. A stand-in was used. Check the internet connection and draw again.`);
    }
    results.forEach(({ report }, index) => {
      const { screen } = chosen[index]!;
      if (report.brokenImages > 0) warnings.push(`A picture on screen ${screen} could not be shown.`);
      if (report.textScale < 0.95) warnings.push(`The text on screen ${screen} did not fit and was made ${Math.round((1 - report.textScale) * 100)}% smaller. Shorter words would keep its size.`);
    });
    if (language === data.language) warnings.push(...claimNotes(chosen, data.brief));
    return { screens: results.map(({ png }, index) => ({ screen: chosen[index]!.screen, png })), warnings };
  }

  async #customFonts(project: Project) {
    const fonts = project.data.plan?.fonts;
    if (!fonts || !this.store.readBytes) return [];
    const formatFor = (file: string): "woff2" | "truetype" | "opentype" =>
      /\.woff2$/i.test(file) ? "woff2" : /\.otf$/i.test(file) ? "opentype" : "truetype";
    const candidates: Array<[string, string | undefined]> = [
      [fonts.display, fonts.displayFile],
      [fonts.text, fonts.textFile],
    ];
    const loaded: Array<{ family: string; bytes: Uint8Array; format: "woff2" | "truetype" | "opentype" }> = [];
    const seen = new Set<string>();
    for (const [family, file] of candidates) {
      if (!file) continue;
      const key = `${family}|${file}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const bytes = await this.store.readBytes(project.folder, file);
      loaded.push({ family, bytes, format: formatFor(file) });
    }
    return loaded;
  }

  #checkScreen(data: ProjectData, screen: number): void {
    if (Number.isInteger(screen) && screen >= 1 && screen <= data.screenshots.length) return;
    throw new FrondFrameError("unknown_screen", `There is no screen ${screen}.`, `This set has ${data.screenshots.length} screens, counted from 1.`);
  }

  async #builtScreen(project: Project, screen: number, size: StoreSize): Promise<BuiltScreen> {
    this.#checkScreen(project.data, screen);
    return (await this.#built(project, size)).screens[screen - 1]!;
  }

  async #built(project: Project, size: StoreSize, language = project.data.language) {
    const { data } = project;
    if (size.device !== data.device) {
      throw new FrondFrameError(
        "wrong_device",
        `The screenshots of this set are from an ${deviceName[data.device]}, and ${size.dimensions} is a size for ${deviceName[size.device]}.`,
        `Start another set with screenshots from a ${deviceNoun(size.device)}.`
      );
    }
    planOf(data);
    const built = buildSet(data, size, await this.#materialOf(project, language));
    if (language === data.language) return built;
    const translated = translateSet(built.screens, language, data.translations[language] ?? {});
    return { screens: translated.screens, warnings: [...built.warnings, ...translated.warnings] };
  }

  async #materialOf({ folder, data }: Project, language = data.language): Promise<Material[]> {
    const names = data.screenshots.map((name, index) => data.localizedScreenshots[language]?.[index] ?? name);
    return Promise.all(names.map((name) => this.#materialFrom(folder, name)));
  }

  /** Kept in memory under a byte budget as long as the asset stays the same. */
  async #materialFrom(folder: string, relativePath: string): Promise<Material> {
    const details = this.store.statAsset ? await this.store.statAsset(folder, relativePath) : null;
    const key = details ? `${folder}|${relativePath}|${details.mtimeMs}|${details.size}` : `${folder}|${relativePath}`;
    if (details) {
      const known = this.#material.get(key);
      if (known) {
        this.#material.delete(key);
        this.#material.set(key, known);
        return known.promise;
      }
    }
    const entry = { promise: Promise.resolve(undefined as unknown as Material), bytes: details?.size ?? 0 };
    entry.promise = (async (): Promise<Material> => {
      const picture = await this.store.readAsset(folder, relativePath);
      const url = `data:image/${picture.info.type};base64,${Buffer.from(picture.bytes).toString("base64")}`;
      const pixels = await this.renderer.pixels(picture);
      const size = picture.bytes.length + pixels.data.length + url.length * 2;
      if (details && this.#material.get(key) === entry) {
        this.#materialBytes += size - entry.bytes;
        entry.bytes = size;
        this.#evictMaterial();
      }
      return {
        picture,
        pixels,
        url,
        aspect: picture.info.width / picture.info.height,
      };
    })();
    if (details) {
      this.#material.set(key, entry);
      this.#materialBytes += entry.bytes;
      this.#evictMaterial();
      entry.promise.catch(() => {
        if (this.#material.get(key) === entry) {
          this.#material.delete(key);
          this.#materialBytes -= entry.bytes;
        }
      });
    }
    return entry.promise;
  }

  #evictMaterial(): void {
    while (this.#material.size > 60 || (this.#materialBytes > this.#maxMaterialBytes && this.#material.size > 1)) {
      const oldestKey = this.#material.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.#material.get(oldestKey)!;
      this.#material.delete(oldestKey);
      this.#materialBytes -= oldest.bytes;
    }
  }
}

const reorder = (data: ProjectData, order: number[]): void => {
  const count = data.screenshots.length;
  if (order.length === 0 || new Set(order).size !== order.length || order.some((screen) => !Number.isInteger(screen) || screen < 1 || screen > count)) {
    throw new FrondFrameError("bad_order", "The order has to list current screen numbers, each at most once.", `For example [2,1,3] to swap the first two, or [1,3] to take the second one out. This set has ${count} screens.`);
  }
  const plan = planOf(data);
  data.plan = { ...plan, screens: order.map((screen) => plan.screens[screen - 1]!) };
  data.screenshots = order.map((screen) => data.screenshots[screen - 1]!);
  data.edits = data.edits.flatMap((edit) => (order.includes(edit.screen) ? [{ ...edit, screen: order.indexOf(edit.screen) + 1 }] : []));
  data.localizedScreenshots = Object.fromEntries(Object.entries(data.localizedScreenshots).map(([language, names]) => [language, order.map((screen) => names[screen - 1] ?? null)]));
};

const pictureNotes = (pictures: Picture[], device: DeviceType, size: StoreSize): string[] => {
  const numbered = pictures.map((picture, index) => ({ ...picture.info, number: index + 1 }));
  const small = numbered.filter((info) => info.width < size.width * 0.55);
  const others = numbered.filter((info) => deviceNoun(detectDevice(info.width, info.height)) !== deviceNoun(device));
  return [
    ...small.map((info) => `Screenshot ${info.number} is only ${info.width} px wide and will look soft. Take it on a current ${deviceName[device]} or its simulator.`),
    ...others.map((info) => `Screenshot ${info.number} (${info.width} x ${info.height}) has the shape of a ${deviceNoun(detectDevice(info.width, info.height))}, the set is for ${deviceName[device]}.`),
  ];
};
