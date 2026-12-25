import assert from "node:assert/strict";
import { test } from "node:test";
import { composeScreen, layoutPlan } from "../src/core/compose.ts";
import { finishEdit, finishElementEdit, finishScreen, foldScreen, readElement, replaceScreenshot } from "../src/core/finish.ts";
import { find, getAttr, parseHtml } from "../src/core/html.ts";
import { normalizePlan, type DesignOptions } from "../src/core/plan.ts";
import { readTexts } from "../src/core/text.ts";
import { PLAN } from "./helpers.ts";

const W = 1320, H = 2868, IMAGE = "https://example.com/shot.png?a=1&b=2";
const base = { device: "iphone" as const, canvasWidth: W, canvasHeight: H, imageUrl: IMAGE };
const make = (options: DesignOptions = {}, source: unknown = PLAN) => {
  const plan = normalizePlan(source, 3, options);
  const layouts = layoutPlan(plan, { canvasWidth: W, canvasHeight: H, device: "iphone", options });
  return plan.screens.map((_, index) => finishScreen(composeScreen(plan, index, layouts[index]!, options), { ...base, options, layout: layouts[index]!, plan, index }));
};

test("a plan becomes finished screens without a model", () => {
  const screens = make();
  screens.forEach(({ html, fatal }, index) => {
    assert.deepEqual(fatal, []);
    assert.doesNotMatch(html, /<ff-/);
    assert.equal((html.match(/data-ff-device-frame=/g) ?? []).length, 1);
    assert.equal((html.match(/data-ff-crop=/g) ?? []).length, index === 0 ? 1 : 0);
    assert.match(html, /^<div [^>]*data-ff-canvas="1320x2868"/);
    assert.match(html, new RegExp(`viewBox="${index * 100} 0 100 `));
    assert.ok(html.includes("shot.png?a=1&amp;b=2"));
  });
});

test("nothing but design gets through", () => {
  const attack = `<div onclick="x()" style="background:url(https://evil.test/a.png);color:red">
    <script>alert(1)</script><style>@import url(//evil.test)</style><iframe src="https://evil.test"></iframe>
    <img src=x onerror=alert(1)><a href="javascript:alert(1)">link</a><form action="//evil.test"><input name=a></form>
    <svg><image href="https://evil.test/i.png"/><use href="https://evil.test/#a"/><use href="#ok"/><foreignObject><b>x</b></foreignObject><animate attributeName=href></animate></svg>
    <p style="background-image:image-set('https://evil.test/b.png' 1x)" class="bg-[url(https://evil.test/c.png)] text-red">text</p>
    <p style="background-image:image-set(data:image/png;base64,AA== 1x, url(https://evil.test/track.png) 2x)">imgset</p>
    <p style="background:image('data:image/png;base64,AA==', 'https://evil.test/fallback.png')">imgfn</p>
    <p style="background:u\\72l(https://evil.test/esc.png);border-image:u/*x*/rl(https://evil.test/cmt.png)">esc</p>
    <p style="background-image:url(data:image/png;base64,AA==)">safe-data</p>
    <ff-device></ff-device><object data="x"></object><math><mi>x</mi></math></div>`;
  const { html } = finishScreen(attack, base);
  assert.doesNotMatch(html, /evil\.test|<script|<style|<iframe|onclick|onerror|javascript:|<form|<input|<object|foreignobject|<animate|<math|<image|u\\72l|u\/\*x\*\/rl/i);
  assert.match(html, /color:red/);
  assert.match(html, /href="#ok"/);
  assert.match(html, /class="text-red"/);
  assert.match(html, /data:image\/png;base64,AA==/);
});

test("glass finish adds rounded frosted halo around device without shrinking border-box and round-trips", () => {
  const glass = make({}, { ...PLAN, finish: "glass" });
  assert.match(glass[0]!.html, /radial-gradient/);
  assert.match(glass[0]!.html, /data-ff-glass="on"/);
  assert.match(glass[0]!.html, /data-ff-glass-halo="true" style="[^"]*border-radius:[^"]*backdrop-filter:blur/);
  assert.doesNotMatch(glass[0]!.html, /data-ff-device-frame="iphone"[^>]*style="[^"]*\bborder:/);
  const folded = foldScreen(glass[0]!.html);
  assert.match(folded.html, /<ff-device[^>]*glass="on"/);
  assert.equal(finishEdit(folded.html, glass[0]!.html, base).html, glass[0]!.html);
  const noShadow = make({ noShadows: true }, { ...PLAN, finish: "glass" })[0]!.html;
  assert.doesNotMatch(noShadow, /box-shadow:/);
});

test("sanitizeNodes strips external img src while preserving safe data:image src", async () => {
  const { sanitizeNodes } = await import("../src/core/finish.ts");
  const { serializeHtml } = await import("../src/core/html.ts");
  const cleaned = serializeHtml(sanitizeNodes(parseHtml('<img src="https://evil.test/x.png"><img src="data:image/png;base64,AA==">')));
  assert.doesNotMatch(cleaned, /evil\.test/);
  assert.match(cleaned, /src="data:image\/png;base64,AA=="/);
});

test("options are kept even if the drawing ignores them", () => {
  const raw = `<div><ff-backdrop></ff-backdrop><ff-device></ff-device><ff-crop x="5" y="20" w="90" h="20"></ff-crop></div>`;
  assert.doesNotMatch(finishScreen(raw, { ...base, options: { avoidCovering: true } }).html, /data-ff-crop=/);
  assert.match(finishScreen(raw, { ...base, options: { noShadows: true } }).html, /data-ff-shadow="off"/);
  assert.doesNotMatch(make({ cleanBackground: true })[0]!.html, /data-ff-backdrop/);
});

test("an answer without a device or text is reported", () => {
  assert.deepEqual(finishScreen("", base).fatal, ["empty"]);
  assert.deepEqual(finishScreen("<div><p>Hi</p></div>", base).fatal, ["device_missing"]);
});

test("folding hides the hardware and an unchanged answer changes nothing", () => {
  for (const { html } of make()) {
    const folded = foldScreen(html);
    assert.equal(folded.imageUrl, IMAGE);
    assert.ok(folded.html.length < html.length / 2);
    assert.doesNotMatch(folded.html, /shot\.png/);
    const again = finishEdit("```html\n" + folded.html + "\n```", html, base);
    assert.deepEqual(again.fatal, []);
    assert.equal(again.html, html);
  }
});

test("an edit can move the device but not remove it", () => {
  const { html } = make()[0]!;
  const folded = foldScreen(html).html;
  const moved = finishEdit(folded.replace(/(<ff-device[^>]*?) left="[^"]*"/, '$1 left="111"'), html, base);
  assert.match(moved.html, /data-ff-device-frame="iphone"[^>]*left:111px/);
  assert.deepEqual(finishEdit(folded.replace(/<ff-device[^>]*><\/ff-device>/, ""), html, base).fatal, ["device_missing"]);
});

test("what was moved by hand survives an edit", () => {
  const dragged = make()[0]!.html.replace(/(data-ff-device-frame="iphone"[^>]*style=")/, "$1translate:12px 30px;");
  assert.match(finishEdit(foldScreen(dragged).html, dragged, base).html, /translate:12px 30px/);
});

test("editing one element leaves the rest alone", () => {
  const html = make()[1]!.html.replace("<h1 ", '<h1 data-ff-node-id="n1" ').replace('data-ff-shadow="on"', 'data-ff-shadow="on" data-ff-node-id="n2"');
  assert.match(readElement(html, "n1")!, /^<h1 data-ff-node-id="n1"/);
  assert.match(readElement(html, "n2")!, /^<ff-device /);
  assert.equal(readElement(html, "nope"), null);

  const changed = finishElementEdit(`Here you go:\n<h1 style="font-size:90px">New words</h1>`, html, "n1", base);
  assert.deepEqual(changed.fatal, []);
  assert.match(changed.html, /<h1 style="font-size:90px" data-ff-node-id="n1">New words<\/h1>/);
  assert.equal(changed.html.replace(/<h1[\s\S]*?<\/h1>/, ""), html.replace(/<h1[\s\S]*?<\/h1>/, ""));

  assert.deepEqual(finishElementEdit("<div>a phone</div>", html, "n2", base).fatal, ["device_missing"]);
  assert.deepEqual(finishElementEdit("<p>x</p>", html, "gone", base).fatal, ["element_missing"]);
  const whole = finishElementEdit(foldScreen(html).html.replace(/Know/, "Meet"), html, "n1", base);
  assert.match(whole.html, /Meet/);
});

test("older screens with a hand-drawn frame can still be edited", () => {
  const old = `<div class="relative w-[1290px] h-[2796px] bg-white"><h2 class="text-7xl">Old</h2><div class="phone"><img src="${IMAGE}" class="w-full"></div></div>`;
  const result = finishEdit(foldScreen(old).html.replace("Old", "Newer"), old, base);
  assert.deepEqual(result.fatal, []);
  assert.match(result.html, /Newer/);
  assert.match(result.html, /src="https:\/\/example\.com\/shot\.png\?a=1&amp;b=2"/);
});

test("replacing the screenshot changes every place that shows it", () => {
  const next = replaceScreenshot(make()[0]!.html, "https://example.com/$&.png");
  assert.doesNotMatch(next, /shot\.png/);
  assert.equal((next.match(/\$&amp;\.png/g) ?? []).length, 2);
});

test("texts come out as whole sentences and go back in with their styling", () => {
  const { html } = make()[0]!;
  const document = readTexts(html);
  assert.deepEqual(document.units.map((unit) => [unit.kind, unit.text]), [["headline", "Water at the <1>right moment</1>"], ["text", "Three plants are waiting"]]);
  const translated = document.apply(new Map([[1, "<1>Rechtzeitig</1> gießen"], [2, "Drei & mehr"]]));
  const headline = find(parseHtml(translated), (element) => element.tag === "h1")!;
  assert.equal(headline.children[0]!.kind === "element" && getAttr(headline.children[0]!, "data-ff-keep"), "true");
  assert.match(translated, /Drei &amp; mehr/);
  assert.match(readTexts(html).apply(new Map([[1, "Ohne Marke <3>kaputt</3>"]])), /<h1[^>]*>Ohne Marke kaputt<\/h1>/);
  assert.equal(readTexts(html).apply(new Map()), html);
});
