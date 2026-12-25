import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { buildScreenDocument } from "../src/core/document.ts";
import { FONT_LIBRARY, fontsInHtml, googleFontsUrl } from "../src/core/fonts.ts";
import { FONT_METRICS } from "../src/core/font-metrics.ts";
import { findLocale, LOCALES, localeFolder } from "../src/core/locales.ts";
import { encodeRgbPng, readImageInfo } from "../src/core/png.ts";
import { editPrompt, planPrompt, readTranslations, translatePrompt } from "../src/core/prompts.ts";
import { DEFAULT_DIMENSIONS, detectDevice, resolveSize, STORE_SIZES } from "../src/core/sizes.ts";
import { findStyle, STYLE_NAMES } from "../src/core/styles.ts";

const decode = (png: Uint8Array): { width: number; height: number; rgb: Uint8Array } => {
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  const parts: Uint8Array[] = [];
  let width = 0, height = 0;
  for (let at = 8; at < png.length; ) {
    const length = view.getUint32(at);
    const type = new TextDecoder().decode(png.subarray(at + 4, at + 8));
    if (type === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      assert.deepEqual([...png.subarray(at + 16, at + 21)], [8, 2, 0, 0, 0], "8 bit, RGB, no alpha");
    }
    if (type === "IDAT") parts.push(png.subarray(at + 8, at + 8 + length));
    at += 12 + length;
  }
  const raw = inflateSync(Buffer.concat(parts));
  const stride = width * 3;
  const rgb = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)];
    for (let x = 0; x < stride; x += 1) {
      const value = raw[y * (stride + 1) + 1 + x]!;
      const left = x >= 3 ? rgb[y * stride + x - 3]! : 0;
      const above = y > 0 ? rgb[(y - 1) * stride + x]! : 0;
      const corner = x >= 3 && y > 0 ? rgb[(y - 1) * stride + x - 3]! : 0;
      const estimate = left + above - corner;
      const [a, b, c] = [Math.abs(estimate - left), Math.abs(estimate - above), Math.abs(estimate - corner)];
      const paeth = a <= b && a <= c ? left : b <= c ? above : corner;
      rgb[y * stride + x] = (value + [0, left, above, (left + above) >> 1, paeth][filter!]!) & 255;
    }
  }
  return { width, height, rgb };
};

test("PNG files have exact pixels and no alpha channel", async () => {
  const width = 23, height = 17;
  const rgba = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) rgba.set([index % 256, (index * 7) % 256, (index * index) % 256, 255], index * 4);
  rgba.set([10, 20, 30, 0], 0);
  const png = await encodeRgbPng(rgba, width, height, [1, 2, 3]);
  const image = decode(png);
  assert.deepEqual([image.width, image.height], [width, height]);
  assert.deepEqual([...image.rgb.subarray(0, 3)], [1, 2, 3], "transparent pixels lie on the matte");
  for (let index = 1; index < width * height; index += 1) {
    assert.deepEqual([...image.rgb.subarray(index * 3, index * 3 + 3)], [...rgba.subarray(index * 4, index * 4 + 3)]);
  }
  assert.deepEqual(readImageInfo(png), { type: "png", width, height, alpha: false });
  await assert.rejects(encodeRgbPng(new Uint8Array(4), 5, 5));
  assert.equal(readImageInfo(new TextEncoder().encode("<html>not a picture</html>")), null);
});

test("Tailwind is loaded for older screens only, and data cannot break out", () => {
  const modern = buildScreenDocument({ html: `<div style="color:red">x</div>`, width: 10, height: 20, tailwindUrl: "https://a.test/tw.js" });
  assert.doesNotMatch(modern, /tw\.js/);
  const old = buildScreenDocument({ html: `<div class="p-4">x</div>`, width: 10, height: 20, tailwindUrl: "https://a.test/tw.js", frameId: "</script><b>" });
  assert.match(old, /<script src="https:\/\/a\.test\/tw\.js">/);
  assert.doesNotMatch(old, /<\/script><b>/);
  const strict = buildScreenDocument({ html: `<div>x</div>`, width: 10, height: 20, tailwindUrl: null, nonce: "abc", parentOrigin: "https://app.example" });
  assert.match(strict, /img-src data: blob:;/);
  assert.match(strict, /"parentOrigin":"https:\/\/app\.example"/);
  assert.match(buildScreenDocument({ html: `<div>x</div>`, width: 10, height: 20, tailwindUrl: null, nonce: "abc", allowExternalImages: true }), /img-src \* data: blob:;/);
});

test("the page loads exactly the fonts a screen uses", () => {
  const html = `<h1 style="font-family:'Bricolage Grotesque'">a</h1><p style="font-family:'Comic Sans'">b</p>`;
  assert.deepEqual(fontsInHtml(html), ["Bricolage Grotesque"]);
  assert.match(googleFontsUrl(["Bricolage Grotesque"])!, /family=Bricolage\+Grotesque/);
  assert.match(buildScreenDocument({ html, width: 1, height: 1, tailwindUrl: null, locale: "Arabic" }), /lang="ar/);
  const noBricolage = buildScreenDocument({ html, width: 1, height: 1, tailwindUrl: null, excludeFonts: ["Bricolage Grotesque", "Inter"] });
  assert.doesNotMatch(noBricolage, /fonts\.googleapis\.com/);
  for (const font of FONT_LIBRARY) assert.ok(FONT_METRICS[font.family], `${font.family} has no measurements`);
});

test("sizes and devices", () => {
  assert.equal(new Set(STORE_SIZES.map((size) => size.dimensions)).size, STORE_SIZES.length);
  assert.equal(resolveSize(null).dimensions, DEFAULT_DIMENSIONS);
  assert.equal(resolveSize("1290x2796").dimensions, "1290x2796");
  assert.equal(resolveSize("1291x2790").device, "iphone");
  assert.equal(resolveSize("nonsense").dimensions, DEFAULT_DIMENSIONS);
  assert.deepEqual([[1179, 2556], [2796, 1290], [2048, 2732], [1080, 2400], [1600, 2560], [0, 0]].map(([w, h]) => detectDevice(w!, h!)), ["iphone", "iphone", "ipad", "android", "android-tablet", "iphone"]);
  for (const size of STORE_SIZES.filter((entry) => entry.store === "google-play")) assert.ok(size.height / size.width <= 2.3 && size.height <= 3840);
});

test("languages map to the folders the stores use", () => {
  assert.equal(new Set(LOCALES.map((locale) => locale.tag)).size, LOCALES.length);
  assert.equal(findLocale("swedish")?.tag, "sv");
  for (const locale of LOCALES) for (const store of ["app-store", "google-play"] as const) assert.match(localeFolder(locale.name, store), /^[A-Za-z0-9-]+$/);
  assert.match(localeFolder("Some / odd: name", "app-store"), /^[A-Za-z0-9-]+$/);
});

test("prompts are complete", () => {
  for (const style of STYLE_NAMES) {
    const { system, user } = planPrompt({ brief: "A timer", screenCount: 3, device: "iphone", canvasWidth: 1320, canvasHeight: 2868, options: { selectedStyle: style, noText: true }, variation: 1, variationCount: 3 });
    assert.doesNotMatch(system, /\{(fonts|layouts|height)\}/);
    assert.match(user, /<brief>\nA timer\n<\/brief>/);
    assert.match(user, /version 2 of 3/);
    assert.doesNotMatch(`${system}${user}`, /undefined|NaN|\[object/);
  }
  assert.equal(findStyle(STYLE_NAMES[1])?.name, STYLE_NAMES[1]);
  assert.match(editPrompt({ request: "Bigger", html: "<div></div>", element: "<p></p>", canvasWidth: 1, canvasHeight: 2 }).system, /One element is selected/);
  assert.match(translatePrompt([{ id: 1, kind: "headline", text: "Hi", budget: 14 }], "Swedish").user, /Svenska, sv/);
  assert.deepEqual([...readTranslations({ 1: " Hej ", 2: { text: "Då" }, 3: "", x: "nej", 4: 5 })], [[1, "Hej"], [2, "Då"]]);
});

test("JPEG EXIF orientation swaps dimensions for rotated portrait images", () => {
  // Minimal JPEG with APP1 EXIF Orientation = 6 (rotate 90 CW) + SOF0 2000x1000 -> reported as 1000x2000.
  const exifPayload = Buffer.concat([
    Buffer.from("Exif\0\0", "ascii"),
    Buffer.from("II", "ascii"),
    Buffer.from([0x2a, 0x00, 0x08, 0x00, 0x00, 0x00]), // TIFF header, IFD0 at offset 8
    Buffer.from([0x01, 0x00]), // 1 entry
    Buffer.from([0x12, 0x01, 0x03, 0x00, 0x01, 0x00, 0x00, 0x00, 0x06, 0x00, 0x00, 0x00]), // Orientation = 6
    Buffer.from([0x00, 0x00, 0x00, 0x00]), // next IFD = 0
  ]);
  const app1Len = Buffer.alloc(2);
  app1Len.writeUInt16BE(exifPayload.length + 2);
  const sof0 = Buffer.from([0xff, 0xc0, 0x00, 0x11, 0x08, 0x03, 0xe8, 0x07, 0xd0, 0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00]); // H=1000, W=2000
  const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe1]), app1Len, exifPayload, sof0, Buffer.from([0xff, 0xd9])]);
  assert.deepEqual(readImageInfo(jpeg), { type: "jpeg", width: 1000, height: 2000, alpha: false });
});

test("adaptive 5-filter PNG encoding round-trips diagonal gradients exactly", async () => {
  const width = 48, height = 32;
  const rgba = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      rgba[i] = (x * 5 + y * 3) & 255;
      rgba[i + 1] = (x * 2 + y * 7) & 255;
      rgba[i + 2] = (x * 3 + y * 4) & 255;
      rgba[i + 3] = 255;
    }
  }
  const png = await encodeRgbPng(rgba, width, height);
  const decoded = decode(png);
  assert.deepEqual([decoded.width, decoded.height], [width, height]);
  for (let i = 0; i < width * height; i += 1) {
    assert.deepEqual([...decoded.rgb.subarray(i * 3, i * 3 + 3)], [...rgba.subarray(i * 4, i * 4 + 3)]);
  }
});
