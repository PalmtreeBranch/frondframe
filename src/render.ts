import { createHash } from "node:crypto";
import { mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { APIRequestContext, Browser, BrowserContext, LaunchOptions, Page, Route } from "playwright-core";
import { buildScreenDocument, type ReadyReport } from "./core/document.ts";
import { encodeRgbPng, readImageInfo } from "./core/png.ts";
import { SNAP_IMAGE_WIDTH, type Pixels } from "./core/snap.ts";
import { FrondFrameError } from "./errors.ts";
import { decodePng } from "./png-reader.ts";
import { startCommand } from "./start.ts";

/**
 * Draws screens with a Chromium-based browser. The browser gets no network at
 * all: every request is answered here, and the only thing fetched is fonts
 * from Google Fonts.
 */

export type FontFile = { body: Buffer; type: string };

/** Plug-in cache for fetched Google Fonts CSS and WOFF2 files. */
export interface FontCache {
  get(address: string): Promise<FontFile | null>;
  set(address: string, file: FontFile): Promise<void>;
}

/** Bounded in-memory LRU font cache. */
export class MemoryFontCache implements FontCache {
  readonly #maxEntries: number;
  readonly #entries = new Map<string, FontFile>();

  constructor(maxEntries = 128) {
    this.#maxEntries = Math.max(1, maxEntries);
  }

  async get(address: string): Promise<FontFile | null> {
    const found = this.#entries.get(address);
    if (!found) return null;
    this.#entries.delete(address);
    this.#entries.set(address, found);
    return found;
  }

  async set(address: string, file: FontFile): Promise<void> {
    this.#entries.delete(address);
    this.#entries.set(address, file);
    while (this.#entries.size > this.#maxEntries) {
      const oldest = this.#entries.keys().next().value;
      if (oldest === undefined) break;
      this.#entries.delete(oldest);
    }
  }
}

/** OS-appropriate persistent cache directory for downloaded Google Fonts. */
export const defaultFontCacheDir = (env: NodeJS.ProcessEnv = process.env): string => {
  if (env.XDG_CACHE_HOME?.trim()) return path.join(env.XDG_CACHE_HOME.trim(), "frondframe", "fonts");
  if (process.platform === "darwin") return path.join(homedir(), "Library", "Caches", "frondframe", "fonts");
  if (process.platform === "win32" && env.LOCALAPPDATA?.trim()) return path.join(env.LOCALAPPDATA.trim(), "frondframe", "fonts");
  return path.join(homedir(), ".cache", "frondframe", "fonts");
};

/** Persistent disk-backed font cache with an in-memory LRU front layer. */
export class DiskFontCache implements FontCache {
  readonly #dir: string;
  readonly #memory: MemoryFontCache;

  constructor(dir = defaultFontCacheDir(), maxMemoryEntries = 128) {
    this.#dir = dir;
    this.#memory = new MemoryFontCache(maxMemoryEntries);
  }

  #paths(address: string): { data: string; meta: string } {
    const hash = createHash("sha256").update(address).digest("hex");
    return { data: path.join(this.#dir, `${hash}.bin`), meta: path.join(this.#dir, `${hash}.json`) };
  }

  async get(address: string): Promise<FontFile | null> {
    const cached = await this.#memory.get(address);
    if (cached) return cached;
    const { data, meta } = this.#paths(address);
    try {
      const [body, rawMeta] = await Promise.all([readFile(data), readFile(meta, "utf8")]);
      const parsed = JSON.parse(rawMeta) as { type?: string };
      const file: FontFile = { body, type: typeof parsed.type === "string" ? parsed.type : "application/octet-stream" };
      await this.#memory.set(address, file);
      return file;
    } catch {
      return null;
    }
  }

  async set(address: string, file: FontFile): Promise<void> {
    await this.#memory.set(address, file);
    const { data, meta } = this.#paths(address);
    try {
      await mkdir(this.#dir, { recursive: true });
      const suffix = `.${process.pid}-${Date.now()}.tmp`;
      await writeFile(data + suffix, file.body);
      await rename(data + suffix, data).catch(async (error) => {
        await unlink(data + suffix).catch(() => {});
        throw error;
      });
      await writeFile(meta + suffix, JSON.stringify({ type: file.type }));
      await rename(meta + suffix, meta).catch(async (error) => {
        await unlink(meta + suffix).catch(() => {});
        throw error;
      });
    } catch {
      // Cache persistence is best-effort.
    }
  }
}

export type RendererOptions = {
  env?: NodeJS.ProcessEnv;
  log?: (message: string) => void;
  /** Closes the browser after this many milliseconds without work. 0 keeps it open until close(). */
  idleMs?: number;
  /** Maximum pages rendered concurrently. Defaults to 3. */
  parallelPages?: number;
  /** Cache for downloaded Google Fonts. Defaults to an in-memory LRU cache. */
  fontCache?: FontCache;
  /** Replaced in tests. */
  launch?: (options: LaunchOptions) => Promise<Browser>;
};

export type CustomFont = { family: string; bytes: Uint8Array; format: "woff2" | "truetype" | "opentype" };

export type RenderJob = {
  html: string;
  /** Size of the file. */
  width: number;
  height: number;
  /** Size the design was made at, when it is scaled. */
  canvasWidth?: number;
  canvasHeight?: number;
  scale?: number;
  locale?: string | null;
  /** Local brand font files inlined as base64 @font-face rules (works 100% offline). */
  customFonts?: CustomFont[];
};

export type Rendered = { png: Uint8Array; width: number; height: number; report: ReadyReport };

export type JpegOptions = { maxWidth: number; maxHeight: number; quality?: number; maxBytes?: number };
export type SheetOptions = { width?: number; gap?: number; maxBytes?: number; format?: "jpeg" | "png" };

const PARALLEL_PAGES = 3;
const PAGE_TIMEOUT = 60_000;
const FONT_TIMEOUT = 20_000;
/** Google Fonts answers with WOFF2 only when it sees a current browser. */
const FONT_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Safari/537.36";

export const isFontAddress = (address: string): boolean => {
  if (!URL.canParse(address)) return false;
  const { protocol, host, pathname } = new URL(address);
  return protocol === "https:" && ((host === "fonts.googleapis.com" && pathname === "/css2") || host === "fonts.gstatic.com");
};

/** Proxy settings the way other command line tools read them. */
export const proxyFromEnv = (env: NodeJS.ProcessEnv): { server: string; username?: string; password?: string; bypass?: string } | undefined => {
  const address = env.HTTPS_PROXY || env.https_proxy || env.ALL_PROXY || env.all_proxy;
  if (!address) return undefined;
  const url = /^[a-z][a-z0-9+.-]*:\/\//i.test(address) ? address : `http://${address}`;
  if (!URL.canParse(url)) return undefined;
  const { protocol, host, username, password } = new URL(url);
  const bypass = env.NO_PROXY || env.no_proxy;
  return {
    server: `${protocol}//${host}`,
    ...(username ? { username: decodeURIComponent(username), password: decodeURIComponent(password) } : {}),
    ...(bypass ? { bypass } : {}),
  };
};

const POLICY_MARK = "<!--ff-policy-->";

const fontMime: Record<CustomFont["format"], string> = { woff2: "font/woff2", truetype: "font/ttf", opentype: "font/otf" };

const buildCustomFontCss = (fonts: CustomFont[]): string => {
  if (fonts.length === 0) return "";
  const rules = fonts.map(({ family, bytes, format }) => {
    const safeFamily = family.replace(/["'\\\r\n]/g, "");
    const b64 = Buffer.from(bytes).toString("base64");
    return `@font-face{font-family:"${safeFamily}";src:url("data:${fontMime[format]};base64,${b64}") format("${format}");font-weight:100 900;font-style:normal;font-display:block}`;
  });
  return `<style>${rules.join("")}</style>`;
};

/** Allows our own script by its hash and nothing else, in case anything slips through the sanitizer. */
const lockDown = (document: string): string => {
  const own = [...document.matchAll(/<script>([\s\S]*?)<\/script>/g)].at(-1)?.[1] ?? "";
  const policy = [
    "default-src 'none'",
    "img-src data:",
    "style-src 'unsafe-inline' https://fonts.googleapis.com",
    "font-src data: https://fonts.gstatic.com",
    `script-src 'sha256-${createHash("sha256").update(own).digest("base64")}'`,
    "base-uri 'none'",
    "form-action 'none'",
  ].join("; ");
  return document.replace(POLICY_MARK, () => `<meta http-equiv="Content-Security-Policy" content="${policy}">`);
};

const readable = (error: unknown): string =>
  String(error instanceof Error ? error.message : error)
    .replace(/\u001b\[[0-9;]*m/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line && !/^[╔║╚═]|^Call log:/.test(line))
    .slice(0, 2)
    .join(" ")
    .slice(0, 300);

const LAUNCH_ARGS = [
  "--font-render-hinting=none",
  // Nothing in a page may reach the network, not even by mistake. Fonts are handed in by the route below.
  "--host-resolver-rules=MAP * ~NOTFOUND",
  "--no-proxy-server",
];

/** What a signal does is up to the program. The browser ends with it either way. */
const SIGNALS = { handleSIGINT: false, handleSIGTERM: false, handleSIGHUP: false };

export type FoundBrowser = { browser: Browser; name: string };

/** FRONDFRAME_BROWSER first, then an installed Chrome or Edge, then the Chromium that Playwright installs. */
export const openBrowser = async (
  env: NodeJS.ProcessEnv,
  launch: (options: LaunchOptions) => Promise<Browser>,
  log: (message: string) => void = () => {}
): Promise<FoundBrowser> => {
  const wanted = env.FRONDFRAME_BROWSER?.trim();
  const candidates: Array<{ name: string; options: LaunchOptions }> = wanted
    ? [{ name: wanted, options: { executablePath: wanted } }]
    : [
        { name: "Google Chrome", options: { channel: "chrome" } },
        { name: "Microsoft Edge", options: { channel: "msedge" } },
        { name: "Chromium from Playwright", options: {} },
      ];
  const problems: string[] = [];
  for (const { name, options } of candidates) {
    for (const chromiumSandbox of [true, false]) {
      try {
        return { browser: await launch({ ...options, args: LAUNCH_ARGS, chromiumSandbox, timeout: 30_000, ...SIGNALS }), name };
      } catch (error) {
        const message = String(error instanceof Error ? error.message : error);
        if (/not found at|executable doesn't exist|ENOENT/i.test(message)) break;
        // Containers and some Linux systems do not offer the sandbox. The page holds no foreign code, see lockDown().
        if (chromiumSandbox && /sandbox/i.test(message)) continue;
        problems.push(`${name}: ${readable(error)}`);
        break;
      }
    }
  }
  const install = `Install Google Chrome or Microsoft Edge, or run: ${startCommand()} install-browser`;
  if (wanted) {
    throw new FrondFrameError(
      "browser_not_started",
      problems.length > 0 ? `The browser in FRONDFRAME_BROWSER did not start. ${problems[0]}` : `There is no browser at ${wanted}, the path in FRONDFRAME_BROWSER.`,
      `Set FRONDFRAME_BROWSER to the program file of a Chromium-based browser, or remove it. ${install}`
    );
  }
  problems.forEach(log);
  throw new FrondFrameError(
    "browser_not_found",
    problems.length > 0 ? `No browser could be started. ${problems.join(" ")}` : "No browser was found. FrondFrame draws the pictures with Chrome, Edge or Chromium.",
    `${install}. To use another Chromium-based browser, set FRONDFRAME_BROWSER to its path.`
  );
};

const closed = () => new FrondFrameError("closed", "The browser was closed.", "Start again with a new Studio or Renderer.");

type ImageBytes = { bytes: Uint8Array; info: { type: string } };

const dataUrl = ({ bytes, info }: ImageBytes): string => `data:image/${info.type};base64,${Buffer.from(bytes).toString("base64")}`;

export class Renderer {
  readonly #env: NodeJS.ProcessEnv;
  readonly #log: (message: string) => void;
  readonly #idleMs: number;
  readonly #parallelPages: number;
  readonly #fontCache: FontCache;
  readonly #launch: ((options: LaunchOptions) => Promise<Browser>) | undefined;
  readonly #fontsInFlight = new Map<string, Promise<FontFile | null>>();
  readonly #waiting: Array<() => void> = [];
  #open: Promise<{ found: FoundBrowser; context: BrowserContext; tools: Page }> | null = null;
  #requests: Promise<APIRequestContext> | null = null;
  #pages = 0;
  #busy = 0;
  #idle: NodeJS.Timeout | undefined;
  #closed = false;

  constructor(options: RendererOptions = {}) {
    this.#env = options.env ?? process.env;
    this.#log = options.log ?? (() => {});
    this.#idleMs = options.idleMs ?? 0;
    this.#parallelPages = Math.max(1, Math.floor(options.parallelPages ?? PARALLEL_PAGES));
    this.#fontCache = options.fontCache ?? new MemoryFontCache();
    this.#launch = options.launch;
  }

  /** Name and version of the browser that is used. Starts it when needed. */
  async browser(): Promise<{ name: string; version: string }> {
    return this.#work(async () => {
      const { found } = await this.#ready();
      return { name: found.name, version: found.browser.version() };
    });
  }

  async render(job: RenderJob): Promise<Rendered> {
    const { html, width, height, canvasWidth = width, canvasHeight = height, scale = 1, locale, customFonts = [] } = job;
    return this.#withPage(async (page) => {
      const failures: string[] = [];
      page.on("pageerror", (error) => failures.push(error.message));
      await page.setViewportSize({ width, height });
      const head = `${buildCustomFontCss(customFonts)}${POLICY_MARK}`;
      const excludeFonts = customFonts.map((font) => font.family);
      const document = buildScreenDocument({ html, width: canvasWidth, height: canvasHeight, scale, locale, tailwindUrl: null, head, ...(excludeFonts.length > 0 ? { excludeFonts } : {}) });
      await page.setContent(lockDown(document), { waitUntil: "domcontentloaded", timeout: PAGE_TIMEOUT });
      const report = await page.evaluate(
        (limit) =>
          Promise.race([
            (window as unknown as { __ffReady?: Promise<ReadyReport> }).__ffReady,
            new Promise<undefined>((resolve) => setTimeout(resolve, limit)),
          ]),
        PAGE_TIMEOUT
      );
      if (!report) {
        throw new FrondFrameError("render_failed", `The page did not finish. ${failures[0] ?? ""}`.trim(), "Try again. If it keeps happening, reset the screens that were edited.");
      }
      const shot = await page.screenshot({ type: "png", clip: { x: 0, y: 0, width, height }, timeout: PAGE_TIMEOUT });
      return { png: await exactPng(shot, width, height), width, height, report };
    });
  }

  /** The picture at the size snap.ts looks at. */
  async pixels(picture: ImageBytes): Promise<Pixels> {
    const { width, height, parts } = await this.#withTools((page) =>
      page.evaluate(
        async ({ url, wanted }) => {
          const image = new Image();
          image.src = url;
          await image.decode();
          const width = Math.min(wanted, image.naturalWidth);
          const height = Math.round((width / image.naturalWidth) * image.naturalHeight);
          const small = await createImageBitmap(image, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" });
          const context = new OffscreenCanvas(width, height).getContext("2d")!;
          context.fillStyle = "#fff";
          context.fillRect(0, 0, width, height);
          context.drawImage(small, 0, 0);
          const { data } = context.getImageData(0, 0, width, height);
          const parts: string[] = [];
          for (let row = 0; row < height; row += 16) {
            const rows = Math.min(16, height - row);
            const rgb = new Uint8Array(rows * width * 3);
            for (let at = 0, from = row * width * 4; at < rgb.length; at += 3, from += 4) {
              rgb[at] = data[from]!;
              rgb[at + 1] = data[from + 1]!;
              rgb[at + 2] = data[from + 2]!;
            }
            parts.push(btoa(Array.from(rgb, (value) => String.fromCharCode(value)).join("")));
          }
          return { width, height, parts };
        },
        { url: dataUrl(picture), wanted: SNAP_IMAGE_WIDTH }
      )
    );
    return { data: Buffer.concat(parts.map((part) => Buffer.from(part, "base64"))), width, height, channels: 3 };
  }

  /** A smaller JPEG of a picture, on white. */
  async jpeg(picture: ImageBytes, { maxWidth, maxHeight, quality = 0.82, maxBytes = Number.MAX_SAFE_INTEGER }: JpegOptions): Promise<Buffer> {
    return this.#collage([dataUrl(picture)], { maxWidth, maxHeight, gap: 0, quality, maxBytes, format: "jpeg" });
  }

  /** Finished screens side by side in one JPEG or PNG, the way they stand next to each other in a store. */
  async sheet(pictures: Uint8Array[], { width = 400, gap = 14, maxBytes = 260_000, format = "jpeg" }: SheetOptions = {}): Promise<Buffer> {
    return this.#collage(
      pictures.map((bytes) => dataUrl({ bytes, info: { type: "png" } })),
      { maxWidth: width, maxHeight: 4000, gap, quality: 0.84, maxBytes, format }
    );
  }

  /** Whether Google Fonts can be reached from here. */
  async fontsReachable(): Promise<boolean> {
    return (await this.#font("https://fonts.googleapis.com/css2?family=Inter:wght@400&display=block")) !== null;
  }

  /** Closes the browser for good. Work that is still under way fails instead of opening another one. */
  async close(): Promise<void> {
    this.#closed = true;
    await this.#shut();
  }

  async #shut(): Promise<void> {
    clearTimeout(this.#idle);
    const [open, requests] = [this.#open, this.#requests];
    this.#open = null;
    this.#requests = null;
    await requests?.then((context) => context.dispose()).catch(() => {});
    await open?.then(({ found }) => found.browser.close()).catch(() => {});
  }

  async #collage(urls: string[], options: { maxWidth: number; maxHeight: number; gap: number; quality: number; maxBytes: number; format: "jpeg" | "png" }): Promise<Buffer> {
    const base64 = await this.#withTools((page) =>
      page.evaluate(
        async ({ urls, maxWidth, maxHeight, gap, quality, maxBytes, format }) => {
          const images = await Promise.all(
            urls.map(async (url) => {
              const image = new Image();
              image.src = url;
              await image.decode();
              const share = Math.min(1, maxWidth / image.naturalWidth, maxHeight / image.naturalHeight);
              const width = Math.max(1, Math.round(image.naturalWidth * share));
              const height = Math.max(1, Math.round(image.naturalHeight * share));
              return { width, height, small: await createImageBitmap(image, { resizeWidth: width, resizeHeight: height, resizeQuality: "high" }) };
            })
          );
          const canvas = new OffscreenCanvas(
            images.reduce((sum, image) => sum + image.width + gap, -gap),
            Math.max(...images.map((image) => image.height))
          );
          const context = canvas.getContext("2d")!;
          context.fillStyle = "#fff";
          context.fillRect(0, 0, canvas.width, canvas.height);
          let left = 0;
          for (const { width, small } of images) {
            context.drawImage(small, left, 0);
            left += width + gap;
          }
          const mime = format === "png" ? "image/png" : "image/jpeg";
          let blob = await canvas.convertToBlob({ type: mime, ...(format === "jpeg" ? { quality } : {}) });
          if (format === "jpeg") {
            for (let lower = quality - 0.1; blob.size > maxBytes && lower > 0.3; lower -= 0.1) {
              blob = await canvas.convertToBlob({ type: mime, quality: lower });
            }
          }
          const bytes = new Uint8Array(await blob.arrayBuffer());
          let text = "";
          for (let at = 0; at < bytes.length; at += 8192) text += String.fromCharCode(...bytes.subarray(at, at + 8192));
          return btoa(text);
        },
        { urls, ...options }
      )
    );
    return Buffer.from(base64, "base64");
  }

  async #ready(): Promise<{ found: FoundBrowser; context: BrowserContext; tools: Page }> {
    if (this.#closed) throw closed();
    if (this.#open) return this.#open;
    // A browser that ends late must not take a newer one along.
    const forget = () => {
      if (this.#open === opening) {
        this.#open = null;
        const staleRequests = this.#requests;
        this.#requests = null;
        void staleRequests?.then((context) => context.dispose()).catch(() => {});
      }
    };
    const opening = (async () => {
      const { chromium } = await import("playwright-core");
      const found = await openBrowser(this.#env, this.#launch ?? ((options) => chromium.launch(options)), this.#log);
      found.browser.on("disconnected", forget);
      const context = await found.browser.newContext({ deviceScaleFactor: 1, serviceWorkers: "block", colorScheme: "light", reducedMotion: "reduce" });
      await context.route("**/*", (route) => this.#answer(route));
      return { found, context, tools: await context.newPage() };
    })();
    this.#open = opening;
    opening.catch(forget);
    return opening;
  }

  async #answer(route: Route): Promise<void> {
    const address = route.request().url();
    const file = isFontAddress(address) ? await this.#font(address) : null;
    try {
      if (file) await route.fulfill({ status: 200, body: file.body, contentType: file.type, headers: { "access-control-allow-origin": "*" } });
      else await route.abort("blockedbyclient");
    } catch {
      // The page was closed while a font was on its way.
    }
  }

  #font(address: string): Promise<FontFile | null> {
    const inFlight = this.#fontsInFlight.get(address);
    if (inFlight) return inFlight;
    const loading = (async (): Promise<FontFile | null> => {
      const cached = await this.#fontCache.get(address);
      if (cached) return cached;
      try {
        this.#requests ??= import("playwright-core").then(({ request }) => {
          const proxy = proxyFromEnv(this.#env);
          return request.newContext({ userAgent: FONT_USER_AGENT, ...(proxy ? { proxy } : {}) });
        });
        const response = await (await this.#requests).get(address, { timeout: FONT_TIMEOUT, maxRedirects: 2, maxRetries: 1 });
        if (response.ok()) {
          const file: FontFile = { body: await response.body(), type: response.headers()["content-type"] ?? "application/octet-stream" };
          await this.#fontCache.set(address, file);
          return file;
        }
        this.#log(`Google Fonts answered ${response.status()} for ${new URL(address).pathname}.`);
      } catch (error) {
        if (!this.#closed) this.#log(`Google Fonts could not be reached: ${readable(error)}`);
      }
      return null;
    })().finally(() => {
      this.#fontsInFlight.delete(address);
    });
    this.#fontsInFlight.set(address, loading);
    return loading;
  }

  async #work<T>(run: () => Promise<T>): Promise<T> {
    this.#busy += 1;
    clearTimeout(this.#idle);
    try {
      return await run();
    } catch (error) {
      if (error instanceof FrondFrameError) throw error;
      if (this.#closed) throw closed();
      if (/cannot be decoded|EncodingError|ImageBitmap could not be allocated/i.test(String(error))) {
        throw new FrondFrameError("not_a_picture", "A picture is damaged and can't be read.", "Open the screenshots one by one, and save or take the damaged one again.");
      }
      throw new FrondFrameError("render_failed", `The browser could not finish. ${readable(error)}`, "Try again. frondframe doctor checks the browser.");
    } finally {
      this.#busy -= 1;
      if (this.#busy === 0 && this.#idleMs > 0) {
        this.#idle = setTimeout(() => void this.#shut(), this.#idleMs);
        this.#idle.unref();
      }
    }
  }

  async #withTools<T>(run: (page: Page) => Promise<T>): Promise<T> {
    return this.#work(async () => run((await this.#ready()).tools));
  }

  async #withPage<T>(run: (page: Page) => Promise<T>): Promise<T> {
    return this.#work(async () => {
      while (this.#pages >= this.#parallelPages) await new Promise<void>((resolve) => this.#waiting.push(resolve));
      this.#pages += 1;
      let page: Page | undefined;
      try {
        page = await (await this.#ready()).context.newPage();
        return await run(page);
      } finally {
        await page?.close().catch(() => {});
        this.#pages -= 1;
        this.#waiting.shift()?.();
      }
    });
  }
}

/** Checks the size and takes the alpha channel out, which both stores refuse. */
const exactPng = async (shot: Uint8Array, width: number, height: number): Promise<Uint8Array> => {
  let png = shot;
  if (readImageInfo(shot)?.alpha !== false) {
    const picture = decodePng(shot);
    png = await encodeRgbPng(picture.rgba, picture.width, picture.height);
  }
  const info = readImageInfo(png);
  if (!info || info.type !== "png" || info.alpha || info.width !== width || info.height !== height) {
    throw new FrondFrameError(
      "render_failed",
      `The browser made a picture of ${info?.width} x ${info?.height} instead of ${width} x ${height}.`,
      "Try another browser through FRONDFRAME_BROWSER."
    );
  }
  return png;
};
