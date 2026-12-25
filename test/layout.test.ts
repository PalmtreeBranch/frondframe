import assert from "node:assert/strict";
import { test } from "node:test";
import { composeScreen, layoutPlan } from "../src/core/compose.ts";
import { screenInset } from "../src/core/devices.ts";
import { LAYOUT_IDS } from "../src/core/layout.ts";
import { normalizePlan, snapPlan } from "../src/core/plan.ts";
import { STORE_SIZES } from "../src/core/sizes.ts";
import { breakLines, textWidth } from "../src/core/type.ts";
import { paint, PLAN, words } from "./helpers.ts";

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

test("a lifted card hides its original and cuts through no line of words, wherever it stands", () => {
  const W = 480, H = 1040;
  const sizes = STORE_SIZES.filter(({ device }) => device === "iphone" || device === "android");
  for (const [high, spacing] of [[150, 26], [290, 34], [400, 43]] as const) {
    for (let y = 90; y + high < H - 60; y += 47) {
      const rows = Array.from({ length: Math.floor((H - 100) / spacing) }, (_, index) => 60 + index * spacing).filter((row) => row + 9 < y - 6 || row > y + high + 6);
      const picture = paint(W, H, [242, 242, 247], [...rows.flatMap((row) => words(30, row, 40)), { x: 24, y, w: 432, h: high, color: [255, 255, 255], radius: 18 }, ...words(50, y + 40, 30)]);
      const focus = { x: 5, y: (y / H) * 100, width: 90, height: (high / H) * 100 };
      const plan = snapPlan(normalizePlan({ ...PLAN, screens: [{ ...PLAN.screens[0], focus }] }, 1), [picture]);
      assert.equal(plan.screens[0]!.layout, "lift");
      for (const size of sizes) {
        const [layout] = layoutPlan(plan, { canvasWidth: size.width, canvasHeight: size.height, device: size.device, imageAspects: [W / H] });
        const { device, crop } = layout!;
        const inset = screenInset(size.device, W / H);
        const at = (edge: number) => ((edge - device.top - device.height * inset.y) / (device.height * (1 - inset.y * 2))) * H;
        const [top, bottom] = [at(crop!.top), at(crop!.top + crop!.cardHeight)];
        const name = `${size.dimensions}, card at ${y} of ${high}: ${top.toFixed(1)} to ${bottom.toFixed(1)}`;
        assert.ok(top <= y + 2 && bottom >= y + high - 2, `${name} leaves the original in sight`);
        assert.deepEqual(rows.filter((row) => (top > row && top < row + 9) || (bottom > row && bottom < row + 9)), [], name);
        const hidden = (device.top + device.height - size.height) / device.height;
        assert.ok(hidden <= 0 || hidden >= 0.045, `${name}: the device is only just cut off`);
      }
    }
  }
});

test("a tall, narrow part grows only as far as the picture allows", () => {
  for (const size of STORE_SIZES) {
    for (const [width, height] of [[12, 60], [30, 60], [90, 60], [40, 45]] as const) {
      for (const y of [0, 15, 40]) {
        const plan = normalizePlan({ ...PLAN, screens: [{ ...PLAN.screens[0], focus: { x: 5, y, width, height } }] }, 1);
        const [layout] = layoutPlan(plan, { canvasWidth: size.width, canvasHeight: size.height, device: size.device });
        const { crop } = layout!;
        const name = `${size.dimensions}, ${width} x ${height} at ${y}`;
        if (crop) assert.ok(crop.left >= 0 && crop.top >= 0 && crop.left + crop.cardWidth <= size.width && crop.top + crop.cardHeight <= size.height, `${name}: card is outside`);
        assert.equal(composeScreen(plan, 0, layout!).includes("<ff-crop"), Boolean(crop), name);
      }
    }
  }
});

test("a person can still make the device larger and smaller when the lifted card sits low", () => {
  const widths = [0.75, 0.9, 1, 1.1, 1.25].map((device) => {
    const plan = normalizePlan({ ...PLAN, size: { device }, screens: [{ ...PLAN.screens[0], focus: { x: 5, y: 58, width: 90, height: 30 } }] }, 1);
    return layoutPlan(plan, { canvasWidth: 1080, canvasHeight: 1920, device: "android" })[0]!.device.width;
  });
  assert.deepEqual([...widths].sort((a, b) => a - b), widths);
  assert.ok(new Set(widths).size >= 4, widths.join(", "));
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

test("avoidCropping shows the whole device on flip and noText screens", () => {
  const short = { canvasWidth: 1080, canvasHeight: 1920, device: "android" as const };
  const options = { avoidCropping: true, largeTypography: true };
  const plan = normalizePlan(
    { ...PLAN, size: { headline: 1.25, device: 1.25 }, screens: [{ ...PLAN.screens[0], layout: "flip", headline: "A very long headline that pushes the flip device up" }] },
    1,
    options
  );
  const [flip] = layoutPlan(plan, { ...short, options });
  assert.ok(flip!.device.top >= 0, `flip top was ${flip!.device.top}`);
  assert.ok(flip!.device.top + flip!.device.height <= flip!.text!.top, "flip overlaps text");

  const noTextOptions = { avoidCropping: true, noText: true };
  const [noTextFlip] = layoutPlan(normalizePlan({ ...PLAN, screens: [{ ...PLAN.screens[0], layout: "flip" }] }, 1, noTextOptions), { ...short, options: noTextOptions });
  assert.ok(noTextFlip!.device.top >= 0 && noTextFlip!.device.top + noTextFlip!.device.height <= short.canvasHeight, "noText flip cropped");
});
