import assert from "node:assert/strict";
import { test } from "node:test";
import { composeScreen, layoutPlan } from "../src/core/compose.ts";
import { LAYOUT_IDS } from "../src/core/layout.ts";
import { normalizePlan } from "../src/core/plan.ts";
import { STORE_SIZES } from "../src/core/sizes.ts";
import { breakLines, textWidth } from "../src/core/type.ts";
import { PLAN } from "./helpers.ts";

const HEADLINES = ["Rest", "Water at the right moment", "Understand everything about your personal finances at home", "Donaudampfschifffahrtsgesellschaft jetzt"];

test("text and device never collide, on any size", () => {
  for (const size of STORE_SIZES) {
    for (const headline of HEADLINES) {
      for (const emphasis of ["marker", "color"]) {
        const plan = normalizePlan(
          { ...PLAN, type: { ...PLAN.type, emphasis }, screens: LAYOUT_IDS.map((layout) => ({ ...PLAN.screens[0], headline, emphasis: headline.split(" ")[0], layout })) },
          LAYOUT_IDS.length
        );
        const layouts = layoutPlan(plan, { canvasWidth: size.width, canvasHeight: size.height, device: size.device });
        layouts.forEach((layout) => {
          const name = `${size.dimensions} ${layout.layout} "${headline}"`;
          const { text, device, crop } = layout;
          assert.ok(text && text.left >= 0 && text.top >= 0 && text.left + text.width <= size.width && text.top + text.height <= size.height, `${name}: text is outside`);
          if (layout.layout === "flip") assert.ok(device.top + device.height <= text.top, `${name}: overlap`);
          else if (layout.layout !== "tilt") assert.ok(device.top >= text.top + text.height, `${name}: overlap`);
          assert.ok(device.width >= size.width * 0.3, `${name}: device is tiny`);
          const hidden = layout.layout === "flip" ? -device.top / device.height : (device.top + device.height - size.height) / device.height;
          if (layout.layout !== "tilt") assert.ok(hidden <= 0 || hidden >= 0.045, `${name}: only just cut off (${hidden.toFixed(3)})`);
          if (crop) assert.ok(crop.left >= 0 && crop.top >= 0 && crop.left + crop.cardWidth <= size.width && crop.top + crop.cardHeight <= size.height, `${name}: card is outside`);
        });
      }
    }
  }
});

test("screens that share a layout share the headline size", () => {
  const plan = normalizePlan({ ...PLAN, screens: HEADLINES.slice(0, 3).map((headline) => ({ headline, layout: "hero" })) }, 3);
  const layouts = layoutPlan(plan, { canvasWidth: 1320, canvasHeight: 2868, device: "iphone" });
  assert.equal(new Set(layouts.map((layout) => layout.headlinePx)).size, 1);
  assert.equal(new Set(layouts.map((layout) => layout.device.top)).size, 1);
});

test("highlighted words stay on one line when there is room", () => {
  const spec = { family: "Inter", weight: 600, tracking: 0 };
  const phrase = "every plant";
  const box = (textWidth("Know every plant", spec) - 0.1) * 100;
  assert.deepEqual(breakLines("Know every plant", spec, 100, box), ["Know every", "plant"]);
  assert.deepEqual(breakLines("Know every plant", spec, 100, box, { text: phrase, extra: 0 }).map((line) => line.replace("\u00a0", " ")), ["Know", "every plant"]);
  assert.equal(breakLines("Know every plant", spec, 100, 200, { text: phrase, extra: 0 }).length, 3);
});

test("no text means no text box", () => {
  const plan = normalizePlan(PLAN, 3, { noText: true });
  const layouts = layoutPlan(plan, { canvasWidth: 1320, canvasHeight: 2868, device: "iphone", options: { noText: true } });
  assert.ok(layouts.every((layout) => layout.text === null));
  assert.doesNotMatch(composeScreen(plan, 0, layouts[0]!, { noText: true }), /<h1|<p/);
});
