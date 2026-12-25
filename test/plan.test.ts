import assert from "node:assert/strict";
import { test } from "node:test";
import { contrast } from "../src/core/color.ts";
import { findRiskyClaims, normalizePlan, surfaceColors } from "../src/core/plan.ts";
import { PLAN } from "./helpers.ts";

test("a plan is complete whatever the model wrote", () => {
  for (const input of [null, "text", [], {}, { screens: "none" }, { screens: [null, 4, {}] }, { plan: PLAN }]) {
    const plan = normalizePlan(input, 3);
    assert.equal(plan.screens.length, 3);
    assert.ok(plan.fonts.display && plan.fonts.text);
    assert.match(plan.palette.accent, /^#[0-9a-f]{6}$/);
  }
});

test("copy is cleaned up", () => {
  const plan = normalizePlan({ screens: [{ headline: "<b>Log</b> it \u2014 fast!", emphasis: "missing", subheadline: "One tap." }] }, 1);
  assert.deepEqual([plan.screens[0]!.headline, plan.screens[0]!.emphasis, plan.screens[0]!.subheadline], ["Log it, fast", "", "One tap"]);
});

test("text can always be read on its background", () => {
  const gray = normalizePlan({ palette: { paper: "#ffffff", ink: "#dddddd", deep: "#111111", onDeep: "#222222", accent: "#fff27a" } }, 1);
  for (const plan of [normalizePlan(PLAN, 3), gray]) {
    for (const tone of ["paper", "deep", "accent"] as const) {
      const colors = surfaceColors(plan, tone);
      assert.ok(contrast(colors.ink, colors.background) >= 4.5, `${tone} ink`);
      assert.ok(contrast(colors.soft, colors.background) >= 3.9, `${tone} soft`);
      assert.ok(contrast(colors.accent, colors.background) >= 2.9, `${tone} accent`);
      assert.ok(contrast(colors.onMarker, colors.marker) >= 4.5, `${tone} marker`);
    }
  }
});

test("a highlight keeps the real accent color", () => {
  assert.equal(surfaceColors(normalizePlan(PLAN, 3), "paper").marker, "#e0912f");
});

test("what the person asked for wins over the plan", () => {
  const covered = normalizePlan(PLAN, 3, { avoidCovering: true, cleanBackground: true });
  assert.deepEqual(covered.screens.map((screen) => screen.layout), ["hero", "flip", "tilt"]);
  assert.equal(covered.backdrop.length, 0);
  assert.equal(covered.screens[0]!.focus, null);
  const whole = normalizePlan(PLAN, 3, { avoidCropping: true, noText: true });
  assert.deepEqual(whole.screens.map((screen) => screen.layout), ["full", "flip", "full"]);
  assert.ok(whole.screens.every((screen) => screen.headline === "" && screen.subheadline === ""));
});

test("only safe shapes reach the backdrop", () => {
  const plan = normalizePlan({ backdrop: [{ kind: "path", d: "M0 0\"/><script>" }, { kind: "path", d: "L0 0" }, { kind: "blob" }, { kind: "circle", x: 9999, y: 0, r: 10 }] }, 1);
  assert.equal(plan.backdrop.length, 1);
  assert.ok(plan.backdrop[0]!.kind === "circle" && plan.backdrop[0]!.x <= 200);
});

test("a focus is read as percent or as shares of one, and dropped when it makes no sense", () => {
  const focus = (value: unknown) => normalizePlan({ screens: [{ focus: value, layout: "lift" }] }, 1).screens[0]!.focus;
  assert.deepEqual({ ...focus({ x: 0.1, y: 0.2, width: 0.8, height: 0.3 }) }, { x: 10, y: 20, width: 80, height: 30, label: "" });
  assert.deepEqual({ ...focus({ x: "10", y: 20, width: 80, height: 30, label: "Card" }) }, { x: 10, y: 20, width: 80, height: 30, label: "Card" });
  for (const value of [{ x: 1, y: 2 }, { x: 0, y: 0, width: 5, height: 5 }, "top", null]) assert.equal(focus(value), null);
});

test("claims that stores reject are pointed out, unless the person wrote them", () => {
  assert.deepEqual(findRiskyClaims("The #1 app, 4.9 stars, free"), ["ranking", "rating", "price"]);
  assert.deepEqual(findRiskyClaims("Free forever", "a free timer"), []);
  assert.deepEqual(findRiskyClaims("Water at the right moment"), []);
});

test("findEmphasisRange handles Unicode case-folding length changes", async () => {
  const { findEmphasisRange } = await import("../src/core/plan.ts");
  const headline = "İstanbul şimdi hazır";
  const range = findEmphasisRange(headline, "hazır");
  assert.ok(range);
  assert.equal(headline.slice(range[0], range[1]), "hazır");
});
