import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import { chromium, type Browser } from "playwright-core";
import { buildScreenDocument } from "../src/core/document.ts";
import { openBrowser } from "../src/render.ts";
import { closeStudio, studioFor } from "./support.ts";

let browser: Browser | undefined;
after(async () => {
  await browser?.close();
  await closeStudio();
});

type Place = { left: number; right: number; top: number };

/** Shows a headline that is 500 pixels wide, and reads where the parts with an id stand. */
const show = async (t: TestContext, headline: string) => {
  if (!(await studioFor(t))) return null;
  browser ??= (await openBrowser(process.env, (options) => chromium.launch(options))).browser;
  const page = await browser.newPage({ viewport: { width: 600, height: 800 } });
  t.after(() => page.close());
  const html = `<div style="position:relative;width:600px;height:800px"><div data-ff-textbox="true" style="position:absolute;left:0;top:0;width:500px;height:600px">${headline}</div></div>`;
  await page.setContent(buildScreenDocument({ html, width: 600, height: 800, tailwindUrl: null }));
  await page.evaluate("window.__ffReady");
  const places = () =>
    page.evaluate(() => Object.fromEntries([...document.querySelectorAll("#ff-stage [id]")].map((element) => [element.id, element.getBoundingClientRect()].map((value) => (typeof value === "string" ? value : { left: value.left, right: value.right, top: value.top }))))) as Promise<Record<string, Place>>;
  return { page, places };
};

const word = (id: string, width: number, kept = false) => `<b id="${id}"${kept ? " data-ff-keep" : ""} style="display:inline-block;width:${width}px">x</b>`;
const near = (actual: number, wanted: number, message: string) => assert.ok(Math.abs(actual - wanted) <= 2, `${message}: ${actual} is not ${wanted}`);

test("a headline with a highlight gets even lines on every side", async (t) => {
  const h1 = (style: string) => `<h1 style="font:20px/60px sans-serif;${style}">${word("one", 200)} ${word("two", 220)} ${word("three", 100, true)}</h1>`;
  // As many words as fit on the first line would leave "three" alone on the second.
  const greedy = (await (await show(t, h1("")))?.places())!;
  if (!greedy) return;
  assert.equal(greedy.two!.top, greedy.one!.top);

  for (const [style, check] of [
    ["", ({ one, two }) => [one!.left, 0, two!.left, 0]],
    ["text-align:center", ({ one, two, three }) => [(one!.left + one!.right) / 2, 250, (two!.left + three!.right) / 2, 250]],
    ["text-align:right", ({ one, three }) => [one!.right, 500, three!.right, 500]],
    ["direction:rtl;text-align:start", ({ one, two }) => [one!.right, 500, two!.right, 500]],
    ["padding:0 10px 0 40px", ({ one, two }) => [one!.left, 40, two!.left, 40]],
  ] as Array<[string, (places: Record<string, Place>) => [number, number, number, number]]>) {
    const { page, places } = (await show(t, h1(`text-wrap:balance;${style}`)))!;
    const shown = await places();
    assert.ok(shown.two!.top > shown.one!.top && shown.three!.top === shown.two!.top, `${style}: ${JSON.stringify(shown)}`);
    const [first, firstWanted, second, secondWanted] = check(shown);
    near(first, firstWanted, `first line, ${style}`);
    near(second, secondWanted, `second line, ${style}`);
    await page.evaluate("window.__ff.fit()");
    assert.deepEqual(await places(), shown, "it stays the same when it is fitted again");
    // The lines are the same in every browser because they do not come from the browser. Only someone who writes in it gets those.
    const look = `(() => { const { paddingLeft, paddingRight, textWrapStyle } = getComputedStyle(document.querySelector("h1")); return [paddingLeft, paddingRight, textWrapStyle]; })()`;
    assert.equal(((await page.evaluate(look)) as string[])[2], "auto");
    await page.evaluate(`document.querySelector("h1").contentEditable = "true"`);
    assert.deepEqual(await page.evaluate(look), [...(style.startsWith("padding") ? ["40px", "10px"] : ["0px", "0px"]), "balance"]);
  }
});

test("a comma stays on the line of the highlighted words", async (t) => {
  // "three" just fits next to "one", but not together with the comma.
  const shown = await show(t, `<h1 style="font:20px/60px sans-serif">${word("one", 300)} ${word("three", 192, true)}, <i id="four">four</i></h1>`);
  if (!shown) return;
  const { one, three, four } = await shown.places();
  assert.ok(three!.top > one!.top, `${JSON.stringify({ one, three })}`);
  assert.ok(four!.left > three!.right, "the words after the comma go on in the same line");
  assert.equal(await shown.page.evaluate(`document.querySelector("h1").textContent`), "x x, four");

  // Where nothing touches the words, they may be the last on their line.
  const apart = await (await show(t, `<h1 style="font:20px/60px sans-serif">${word("one", 300)} ${word("three", 192, true)} four</h1>`))!.places();
  assert.equal(apart.three!.top, apart.one!.top);
});

test("letters get the shape for their size in every browser", async (t) => {
  const shown = await show(t, `<h1 style="font-size:90px">Large <span style="font-size:40px">small</span></h1><p style="font-size:30px;font-variation-settings:'wght' 650">Own</p>`);
  if (!shown) return;
  assert.deepEqual(await shown.page.evaluate(`[...document.querySelectorAll("h1, h1 span, p")].map((element) => getComputedStyle(element).fontVariationSettings)`), ['"opsz" 90', '"opsz" 40', '"wght" 650']);
});
