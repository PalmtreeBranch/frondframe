import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { after, test } from "node:test";
import { deflateSync } from "node:zlib";
import type { Browser, LaunchOptions } from "playwright-core";
import { encodeRgbPng, readImageInfo } from "../src/core/png.ts";
import { snapRegion } from "../src/core/snap.ts";
import { decodePng } from "../src/png-reader.ts";
import { isFontAddress, openBrowser, proxyFromEnv, Renderer, DiskFontCache, MemoryFontCache } from "../src/render.ts";
import { paint, words, type Rgb } from "./helpers.ts";
import { closeStudio, failsWith, SHOTS, studioFor, tempFolder } from "./support.ts";

after(closeStudio);

const picture = async (...args: Parameters<typeof paint>) => {
  const { data, width, height } = paint(...args);
  const rgba = new Uint8Array(width * height * 4).fill(255);
  for (let from = 0, to = 0; from < data.length; from += 3, to += 4) rgba.set(data.subarray(from, from + 3), to);
  return { bytes: await encodeRgbPng(rgba, width, height), info: { type: "png" } };
};
const near = (actual: ArrayLike<number>, wanted: Rgb, message?: string) => wanted.forEach((value, index) => assert.ok(Math.abs(actual[index]! - value) <= 6, `${message ?? "color"}: ${Array.from(actual)} is not ${wanted}`));

test("a file has exactly the size that was asked for, without transparency", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const html = `<div style="position:relative;width:1320px;height:2870px;background:#123456"><div style="position:absolute;right:0;bottom:0;width:100px;height:100px;background:#ff0000"></div></div>`;
  const { png } = await studio.renderer.render({ html, width: 1206, height: 2622, canvasWidth: 1320, canvasHeight: 2870, scale: 1206 / 1320 });
  assert.deepEqual(readImageInfo(png), { type: "png", width: 1206, height: 2622, alpha: false });
  const { rgba } = decodePng(png);
  near(rgba.subarray(0, 3), [0x12, 0x34, 0x56], "first pixel");
  near(rgba.subarray(-4, -1), [255, 0, 0], "last pixel");
});

test("a page reaches no address and runs no script but our own", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const hits: string[] = [];
  const server = createServer((request, response) => {
    hits.push(request.url!);
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  t.after(() => server.close());
  const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const html = `<div style="position:relative;width:400px;height:800px;background:#00ff00 url(${at}/background.png)">
    <style>@import url(${at}/import.css); .x { background: url(${at}/rule.png) }</style><link rel="stylesheet" href="${at}/link.css">
    <img src="${at}/picture.png" onerror="document.body.innerHTML='';fetch('${at}/handler')" style="width:9px;height:9px">
    <iframe src="${at}/frame"></iframe><script>document.body.innerHTML="";fetch("${at}/script")</script></div>`;
  const { png, report } = await studio.renderer.render({ html, width: 400, height: 800 });
  assert.deepEqual(hits, []);
  assert.equal(report.brokenImages, 1);
  near(decodePng(png).rgba.subarray(0, 3), [0, 255, 0], "the page is still there");
});

test("a font that can't be fetched is reported", async (t) => {
  if (!(await studioFor(t))) return;
  const { NO_PROXY, no_proxy, https_proxy, ...env } = process.env;
  const log: string[] = [];
  const offline = new Renderer({ env: { ...env, HTTPS_PROXY: "http://127.0.0.1:9" }, log: (line) => void log.push(line) });
  t.after(() => offline.close());
  const html = `<div style="position:relative;width:400px;height:800px;font-family:'Bricolage Grotesque',sans-serif">Words</div>`;
  const { report } = await offline.render({ html, width: 400, height: 800 });
  assert.deepEqual(report.missingFonts, ["Bricolage Grotesque"]);
  assert.equal(await offline.fontsReachable(), false);
  assert.match(log.join("\n"), /Google Fonts could not be reached/);
});

test("pictures are made smaller the way they are needed", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const shot = await picture(960, 2088, [10, 200, 30], [{ x: 0, y: 0, w: 480, h: 2088, color: [200, 20, 40] }]);
  const pixels = await studio.renderer.pixels(shot);
  assert.deepEqual([pixels.width, pixels.height, pixels.channels, pixels.data.length], [480, 1044, 3, 480 * 1044 * 3]);
  const last = pixels.data.length - 3;
  near(pixels.data.subarray(0, 3), [200, 20, 40], "left");
  near(pixels.data.subarray(last), [10, 200, 30], "right");

  const damaged = Buffer.from(shot.bytes);
  damaged.fill(7, 60);
  await assert.rejects(studio.renderer.pixels({ ...shot, bytes: damaged }), failsWith("not_a_picture", /damaged/));

  const small = await studio.renderer.jpeg(shot, { maxWidth: 500, maxHeight: 1044 });
  assert.deepEqual(readImageInfo(small), { type: "jpeg", width: 480, height: 1044, alpha: false });
  const sheet = await studio.renderer.sheet([shot.bytes, shot.bytes, shot.bytes], { width: 240, gap: 10 });
  assert.deepEqual(readImageInfo(sheet), { type: "jpeg", width: 740, height: 522, alpha: false });
});

test("a card is lifted out at its own edges, also with the next card close below", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const bytes = await readFile(path.join(SHOTS, "01-today.png"));
  const pixels = await studio.renderer.pixels({ bytes, info: readImageInfo(bytes)! });
  // The card "Water today" of the made-up app, in points of its 402 x 874 screen. The next card starts at 495.
  const [top, bottom] = [182, 479];
  for (let above = -2; above <= 2; above += 0.5) {
    for (let below = -2; below <= 2; below += 0.5) {
      const y = (top / 874) * 100 + above;
      const card = snapRegion(pixels, { x: 5, y, width: 90, height: (bottom / 874) * 100 + below - y });
      const [upper, lower] = [(card.y / 100) * 874 - top, bottom - ((card.y + card.height) / 100) * 874];
      const where = `${above} and ${below} percent off: ${upper.toFixed(1)} and ${lower.toFixed(1)} points inside`;
      assert.ok(card.radius !== undefined && upper >= -0.5 && upper < 3.5 && lower >= -0.5 && lower < 3.5, where);
    }
  }
});

test("a guess that is much too small still finds the whole card", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const bytes = await readFile(path.join(SHOTS, "02-plant.png"));
  const pixels = await studio.renderer.pixels({ bytes, info: readImageInfo(bytes)! });
  // The card "Soil moisture", 20 to 382 points across and 434 to 649 down. The first guess came from a model and cut its title.
  for (const guess of [{ x: 22, y: 52, width: 56, height: 18 }, { x: 27, y: 54, width: 46, height: 16 }, { x: 11, y: 50, width: 60, height: 20 }]) {
    const card = snapRegion(pixels, guess);
    const inside = [(card.x / 100) * 402 - 20, 382 - ((card.x + card.width) / 100) * 402, (card.y / 100) * 874 - 434, 649 - ((card.y + card.height) / 100) * 874];
    assert.ok(card.radius !== undefined && inside.every((points) => points >= -0.5 && points < 3.5), `${JSON.stringify(guess)}: ${inside.map((points) => points.toFixed(1)).join(", ")} points inside`);
  }
});

test("a piece is not lifted when its side cuts a line of words", () => {
  const lines = [260, 330, 400, 470].flatMap((y) => words(30, y, 40));
  const list = paint(480, 1040, [255, 255, 255], lines);
  assert.equal(snapRegion(list, { x: 30, y: 23, width: 66, height: 26 }).cuts, true);
  assert.equal(snapRegion(list, { x: 3, y: 23, width: 94, height: 26 }).cuts, undefined);
  // The edge of a card beside the words is a line, not something that is cut.
  const beside = paint(480, 1040, [255, 255, 255], [...lines, { x: 14, y: 0, w: 3, h: 1040, color: [120, 120, 120] }]);
  assert.equal(snapRegion(beside, { x: 4.6, y: 23, width: 92, height: 26 }).cuts, undefined);
});

test("a card that ends out of sight is not cut through an icon beside the guess", () => {
  const card = { x: 24, y: 200, w: 432, h: 420, color: [255, 255, 255] as Rgb, radius: 20 };
  const icon = { x: 44, y: 430, w: 40, h: 50, color: [40, 90, 60] as Rgb };
  const rows = [380, 405, 500, 540, 580].flatMap((y) => words(100, y, 36));
  // The top of the card is too far away to be found, and the quiet line in the guess would run through the icon.
  const guess = { x: 25, y: 43.75, width: 55, height: 15 };
  assert.equal(snapRegion(paint(480, 1040, [242, 242, 247], [card, icon, ...rows]), guess).cuts, true);
  const clear = snapRegion(paint(480, 1040, [242, 242, 247], [card, ...rows]), guess);
  assert.ok(clear.cuts === undefined && clear.radius !== undefined && Math.abs(clear.x - 5) < 0.7 && Math.abs(clear.y + clear.height - (620 / 1040) * 100) < 0.7, JSON.stringify(clear));
});

test("separators and lines of text inside a card are not taken for its edges", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  // Name, card in points (top, bottom), and guesses that end close to such a line.
  for (const [file, top, bottom, guess] of [
    ["03-light.png", 460, 704, { x: 15, y: 54.1, width: 58, height: 21.9 }],
    ["01-today.png", 495, 585, { x: 15, y: 61.1, width: 62, height: 5.8 }],
  ] as const) {
    const bytes = await readFile(path.join(SHOTS, file));
    const found = snapRegion(await studio.renderer.pixels({ bytes, info: readImageInfo(bytes)! }), guess);
    const inside = [(found.y / 100) * 874 - top, bottom - ((found.y + found.height) / 100) * 874];
    assert.ok(found.radius !== undefined && inside.every((points) => points >= -0.5 && points < 3.5), `${file}: ${inside.map((points) => points.toFixed(1)).join(" and ")} points inside`);
  }
});

test("a highlight that needs two lines ends where the words end", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const render = async (words: string) => {
    const html = `<div style="position:relative;width:600px;height:800px;background:#ffffff"><div data-ff-textbox="headline" style="position:absolute;left:50px;top:50px;width:500px;height:400px">
      <h1 style="margin:0;font:700 80px/100px sans-serif;color:#ffcc00"><span data-ff-keep style="display:inline-block;background:#ffcc00;-webkit-box-decoration-break:clone;box-decoration-break:clone">${words}</span></h1></div></div>`;
    const { png, report } = await studio.renderer.render({ html, width: 600, height: 800 });
    const { rgba } = decodePng(png);
    const at = (x: number, y: number) => rgba.subarray((y * 600 + x) * 4, (y * 600 + x) * 4 + 3);
    return { first: at(60, 100), second: at(60, 200), rest: at(530, 200), below: at(60, 500), scale: report.textScale };
  };
  const long = await render("wwwwwww iii");
  near(long.first, [255, 204, 0], "first line");
  near(long.second, [255, 204, 0], "second line");
  near(long.rest, [255, 255, 255], "after the last word");
  near((await render("www")).second, [255, 255, 255], "one line stays one line");

  // A headline that is highlighted from the first word to the last gets smaller like any other.
  const crowded = await render(Array(12).fill("www").join(" "));
  assert.ok(crowded.scale < 1 && crowded.scale > 0.5, `scale ${crowded.scale}`);
  near(crowded.below, [255, 255, 255], "below the box");
});

test("a missing browser is explained", async () => {
  const tried: LaunchOptions[] = [];
  const fail = (message: string) => async (options: LaunchOptions): Promise<Browser> => {
    tried.push(options);
    throw new Error(message);
  };
  await assert.rejects(openBrowser({}, fail("Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome")), failsWith("browser_not_found", /or run: node .*cli\.js"? install-browser/));
  assert.deepEqual(tried.map(({ channel }) => channel), ["chrome", "msedge", undefined]);
  await assert.rejects(openBrowser({ FRONDFRAME_BROWSER: "/no/browser" }, fail("Failed to launch: spawn /no/browser ENOENT")), failsWith("browser_not_started", /\/no\/browser.*FRONDFRAME_BROWSER/));
  await assert.rejects(openBrowser({}, fail("Target closed: libnss3.so is missing")), failsWith("browser_not_found", /libnss3\.so/));

  // Where the sandbox is not available, the browser starts without it.
  const browser = {} as Browser;
  const picky = async ({ chromiumSandbox }: LaunchOptions) => {
    if (chromiumSandbox) throw new Error("No usable sandbox!");
    return browser;
  };
  assert.equal((await openBrowser({}, picky)).browser, browser);
});

test("every browser that was opened is closed again", async () => {
  type Fake = { closed: boolean; gone: () => void };
  const opened: Fake[] = [];
  const launch = async () => {
    const fake: Fake = { closed: false, gone: () => {} };
    opened.push(fake);
    return {
      on: (_: string, run: () => void) => (fake.gone = run),
      version: () => "1",
      newContext: async () => ({ route: async () => {}, newPage: async () => ({}) }),
      close: async () => void (fake.closed = true),
    } as unknown as Browser;
  };
  const renderer = new Renderer({ env: {}, idleMs: 20, launch });
  await renderer.browser();
  while (!opened[0]!.closed) await new Promise((resolve) => setTimeout(resolve, 5));
  // It is needed again before the first one has reported that it is gone.
  await renderer.browser();
  opened[0]!.gone();
  await renderer.browser();
  assert.equal(opened.length, 2);
  await renderer.close();
  assert.deepEqual(opened.map((fake) => fake.closed), [true, true]);
  await assert.rejects(renderer.browser(), failsWith("closed"));
  assert.equal(opened.length, 2);
});

test("only Google Fonts can be fetched, through the proxy that is set", () => {
  assert.equal(isFontAddress("https://fonts.googleapis.com/css2?family=Inter"), true);
  assert.equal(isFontAddress("https://fonts.gstatic.com/s/inter/v1/a.woff2"), true);
  for (const address of ["http://fonts.gstatic.com/a", "https://fonts.googleapis.com/other", "https://fonts.gstatic.com.example.com/a", "https://user@example.com/fonts.gstatic.com", "file:///etc/passwd", "nonsense"]) {
    assert.equal(isFontAddress(address), false, address);
  }
  assert.equal(proxyFromEnv({}), undefined);
  assert.deepEqual(proxyFromEnv({ HTTPS_PROXY: "http://me:p%40ss@proxy.local:8080", NO_PROXY: "localhost" }), { server: "http://proxy.local:8080", username: "me", password: "p@ss", bypass: "localhost" });
  assert.deepEqual(proxyFromEnv({ https_proxy: "proxy.local:8080" }), { server: "http://proxy.local:8080" });
});

test("a PNG with transparency can be read, whatever its filters", () => {
  const [width, height, stride] = [7, 5, 28];
  const pixels = Uint8Array.from({ length: height * stride }, (_, index) => (index * 37 + (index >> 3) * 11) % 256);
  const rows = Array.from({ length: height }, (_, filter) => {
    const row = [filter];
    for (let x = 0; x < stride; x += 1) {
      const at = filter * stride + x;
      const left = x >= 4 ? pixels[at - 4]! : 0;
      const above = filter > 0 ? pixels[at - stride]! : 0;
      const corner = x >= 4 && filter > 0 ? pixels[at - stride - 4]! : 0;
      const paeth = [left, above, corner].sort((one, other) => Math.abs(left + above - corner - one) - Math.abs(left + above - corner - other))[0]!;
      row.push((pixels[at]! - [0, left, above, (left + above) >> 1, paeth][filter]!) & 255);
    }
    return row;
  });
  const chunk = (type: string, data: Uint8Array) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const header = Buffer.from([0, 0, 0, width, 0, 0, 0, height, 8, 6, 0, 0, 0]);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", deflateSync(Buffer.from(rows.flat()))), chunk("IEND", Buffer.alloc(0))]);
  assert.equal(readImageInfo(png)?.alpha, true);
  assert.deepEqual(decodePng(png), { width, height, rgba: pixels });
});

test("font caches persist to disk and bound memory entries", async (t) => {
  const mem = new MemoryFontCache(2);
  await mem.set("a", { body: Buffer.from("A"), type: "text/css" });
  await mem.set("b", { body: Buffer.from("B"), type: "text/css" });
  assert.equal((await mem.get("a"))?.body.toString(), "A");
  await mem.set("c", { body: Buffer.from("C"), type: "text/css" });
  assert.equal(await mem.get("b"), null);
  assert.equal((await mem.get("a"))?.body.toString(), "A");
  assert.equal((await mem.get("c"))?.body.toString(), "C");

  const dir = await tempFolder(t);
  const disk = new DiskFontCache(dir);
  await disk.set("https://fonts.googleapis.com/css2?family=Inter", { body: Buffer.from("@font-face{}"), type: "text/css; charset=utf-8" });
  const fresh = new DiskFontCache(dir);
  const loaded = await fresh.get("https://fonts.googleapis.com/css2?family=Inter");
  assert.equal(loaded?.body.toString(), "@font-face{}");
  assert.equal(loaded?.type, "text/css; charset=utf-8");
});

test("sheet supports PNG output and render accepts inline custom fonts", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const shot = await picture(400, 800, [20, 40, 80], []);
  const sheetPng = await studio.renderer.sheet([shot.bytes, shot.bytes], { width: 160, gap: 10, format: "png" });
  assert.deepEqual(readImageInfo(sheetPng), { type: "png", width: 330, height: 320, alpha: true });

  // Custom local font CSS is injected and allowed by CSP font-src data:
  const rendered = await studio.renderer.render({
    html: `<div style="width:300px;height:200px;background:#fff;font-family:'BrandLocal',sans-serif">Hello</div>`,
    width: 300,
    height: 200,
    customFonts: [{ family: "BrandLocal", bytes: new Uint8Array([0x77, 0x4f, 0x46, 0x32]), format: "woff2" }],
  });
  assert.deepEqual(readImageInfo(rendered.png), { type: "png", width: 300, height: 200, alpha: false });
});
