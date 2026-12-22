import assert from "node:assert/strict";
import { test } from "node:test";
import { snapPlan, normalizePlan } from "../src/core/plan.ts";
import { distanceToPath, flattenPath, isInside } from "../src/core/shape.ts";
import { snapRegion } from "../src/core/snap.ts";
import { PLAN, paint, words } from "./helpers.ts";

const W = 480, H = 1040;
const percent = (box: { x: number; y: number; w: number; h: number }) => ({ x: (box.x / W) * 100, y: (box.y / H) * 100, width: (box.w / W) * 100, height: (box.h / H) * 100 });
const close = (actual: Record<string, unknown>, expected: Record<string, number>, tolerance = 0.7) => {
  for (const [key, value] of Object.entries(expected)) assert.ok(Math.abs(Number(actual[key]) - value) <= tolerance, `${key}: ${actual[key]} should be ${value.toFixed(2)}`);
};

const card = { x: 24, y: 300, w: 432, h: 220 };
const picture = paint(W, H, [242, 242, 247], [
  ...words(30, 120, 20),
  { ...card, color: [255, 255, 255], radius: 20 },
  ...words(44, 330, 14), ...words(44, 400, 30), ...words(44, 470, 24),
  ...words(30, 620, 30),
]);

test("a rough box snaps to the card, with its corners", () => {
  for (const [dx, dy] of [[0, 0], [2, 1.5], [-2, -1], [1, -2]]) {
    const target = percent(card);
    const snapped = snapRegion(picture, { ...target, x: target.x + dx!, y: target.y + dy! });
    close(snapped, target);
    assert.ok(Math.abs((snapped.radius ?? 0) - (20 / card.w) * 100) < 1.6, `radius ${snapped.radius}`);
    assert.equal(snapped.cuts, undefined);
  }
});

test("a section title above a card is left out", () => {
  const titled = paint(W, H, [242, 242, 247], [...words(24, 270, 8), { ...card, color: [255, 255, 255], radius: 20 }, ...words(44, 330, 14), ...words(44, 470, 24)]);
  const wanted = percent({ x: card.x, y: 262, w: card.w, h: card.y + card.h - 262 });
  close(snapRegion(titled, wanted), percent(card));
});

test("a region that cuts through content is not lifted", () => {
  const busy = paint(W, H, [255, 255, 255], Array.from({ length: 50 }, (_, column) => ({ x: 10 + column * 9, y: 0, w: 5, h: H, color: [40, 40, 40] as [number, number, number] })));
  assert.equal(snapRegion(busy, { x: 5, y: 30, width: 90, height: 20 }).cuts, true);
  const plan = snapPlan(normalizePlan(PLAN, 3), [busy, null, null]);
  assert.equal(plan.screens[0]!.focus, null);
  assert.equal(plan.screens[0]!.layout, "full");
});

test("pictures that cannot be read leave the region as it was", () => {
  assert.deepEqual(snapRegion({ data: new Uint8Array(3), width: 1, height: 1, channels: 3 }, { x: 5, y: 5, width: 50, height: 20 }), { x: 5, y: 5, width: 50, height: 20 });
});

test("shapes are measured the way SVG draws them", () => {
  const square = flattenPath("M0 0H100V100H0Z");
  assert.equal(isInside(square, 50, 50), true);
  assert.equal(isInside(square, 150, 50), false);
  const arc = flattenPath("M0 50A50 50 0 0 1 100 50");
  assert.ok(distanceToPath(arc, 50, 0) < 1);
  const curve = flattenPath("m0 0c0 50 100 50 100 0");
  assert.ok(Math.abs(distanceToPath(curve, 50, 37.5)) < 1);
});
