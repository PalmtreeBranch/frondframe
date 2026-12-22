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
});

test("the page loads exactly the fonts a screen uses", () => {
  const html = `<h1 style="font-family:'Bricolage Grotesque'">a</h1><p style="font-family:'Comic Sans'">b</p>`;
  assert.deepEqual(fontsInHtml(html), ["Bricolage Grotesque"]);
  assert.match(googleFontsUrl(["Bricolage Grotesque"])!, /family=Bricolage\+Grotesque/);
  assert.match(buildScreenDocument({ html, width: 1, height: 1, tailwindUrl: null, locale: "Arabic" }), /lang="ar/);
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
