import assert from "node:assert/strict";
import { test } from "node:test";
import { composeScreen, layoutPlan } from "../src/core/compose.ts";
import { mergePlan, normalizePlan, type SetPlan } from "../src/core/plan.ts";
import { followRequest, readRevision, revisePrompt } from "../src/core/prompts.ts";
import { PLAN } from "./helpers.ts";

const W = 1320, H = 2868;
const plan = normalizePlan(PLAN, 3);
const layouts = (of: SetPlan, height = H) => layoutPlan(of, { canvasWidth: W, canvasHeight: height, device: "iphone" });

test("only what is named changes", () => {
  const after = mergePlan(plan, {
    palette: { accent: "#3355ff" },
    screens: [{ screen: 2, headline: "Never lose a plant again", emphasis: "" }],
  });
  assert.equal(after.palette.accent, "#3355ff");
  assert.deepEqual({ ...after.palette, accent: "" }, { ...plan.palette, accent: "" });
  assert.equal(after.screens[1]!.headline, "Never lose a plant again");
  assert.equal(after.screens[1]!.subheadline, plan.screens[1]!.subheadline);
  assert.deepEqual([after.screens[0], after.screens[2]], [plan.screens[0], plan.screens[2]]);
  assert.deepEqual(after.backdrop, plan.backdrop);
});

test("a plan that is merged with nothing stays the same", () => {
  for (const changes of [null, undefined, "x", {}, { screens: [] }, { screens: [{ screen: 9, headline: "No such picture" }] }]) {
    assert.deepEqual(mergePlan(plan, changes), plan);
  }
});

test("words that a person wrote survive a change of something else", () => {
  const words = { headline: "Water now! \u2014 or don't.", emphasis: "Water now!", subheadline: "Never forget it again. Really." };
  const mine: SetPlan = { ...plan, screens: plan.screens.map((screen, index) => (index === 0 ? { ...screen, ...words } : screen)) };
  const after = mergePlan(mine, { palette: { accent: "#3355ff" }, screens: [{ screen: 1, tone: "deep" }] });
  assert.deepEqual(after.screens[0], { ...mine.screens[0], tone: "deep" });
  assert.equal(mergePlan(mine, { screens: [{ screen: 1, headline: "Water today", emphasis: "" }] }).screens[0]!.subheadline, words.subheadline);
  assert.equal(mergePlan(mine, { screens: [{ screen: 1, tone: "deep" }] }, { noText: true }).screens[0]!.headline, "");
});

test("a model that cannot see the screenshots may take an enlarged part away, but not move it", () => {
  const lines: Array<[number, number]> = [[12, 13.4], [52.1, 54]];
  const measured = normalizePlan({ ...PLAN, screens: [{ ...PLAN.screens[0], focus: { ...PLAN.screens[0]!.focus, radius: 5, lines } }] }, 1);
  assert.deepEqual(measured.screens[0]!.focus!.lines, lines);
  assert.doesNotMatch(revisePrompt({ request: "Make it calmer", plan: measured, device: "iphone", canvasWidth: W, canvasHeight: H }).user, /"lines"/);
  const answer = (focus: unknown) => mergePlan(measured, readRevision({ changes: { screens: [{ screen: 1, tone: "deep", focus }] } }, 1)!.changes).screens[0]!;
  assert.deepEqual(answer({ label: "Card", x: 5, y: 60, width: 90, height: 30 }), { ...measured.screens[0], tone: "deep" });
  assert.deepEqual([answer(null).focus, answer(null).layout, answer(null).tone], [null, "hero", "deep"]);
});

test("text colors that a person picked stay until their background changes", () => {
  const mine: SetPlan = { ...plan, palette: { ...plan.palette, paper: "#ffffff", ink: "#d04040", deep: "#123020", onDeep: "#7fb08f" } };
  assert.deepEqual(mergePlan(mine, { palette: { accent: "#3355ff" }, type: { align: "left" } }).palette, { ...mine.palette, accent: "#3355ff" });
  assert.notEqual(mergePlan(mine, { palette: { paper: "#c03030" } }).palette.ink, "#d04040");
  assert.equal(mergePlan(mine, { palette: { paper: "#c03030" } }).palette.onDeep, "#7fb08f");
});

test("an empty backdrop clears it, and the maker's choices still win", () => {
  assert.deepEqual(mergePlan(plan, { backdrop: [] }).backdrop, []);
  assert.deepEqual(mergePlan(plan, { screens: [{ screen: 1, layout: "lift" }] }, { avoidCovering: true }).screens[0]!.layout, "hero");
});

test("the size factors change text and device, within limits", () => {
  const sized = (size: object) => layouts(mergePlan(plan, { size, screens: [1, 2, 3].map((screen) => ({ screen, layout: "hero", headline: "Water at the right moment", subheadline: "" })) }));
  const [normal, bigText, smallText, bigDevice, smallDevice] = [{}, { headline: 1.2 }, { headline: 0.8 }, { device: 1.1 }, { device: 0.8 }].map((size) => sized(size)[0]!);
  assert.ok(bigText!.headlinePx > normal!.headlinePx && normal!.headlinePx > smallText!.headlinePx);
  assert.ok(bigDevice!.device.width > normal!.device.width && normal!.device.width > smallDevice!.device.width);
  // A smaller device stands in the middle of the free space.
  const free = [smallDevice!.device.top - smallDevice!.text!.top - smallDevice!.text!.height, H - smallDevice!.device.top - smallDevice!.device.height];
  assert.ok(Math.abs(free[0]! - free[1]!) < H * 0.02 && free[0]! > 0, `free space: ${free}`);
  assert.equal(normalizePlan({ size: { headline: 9, device: -3 } }, 1).size.headline, 1.25);
  assert.equal(normalizePlan({ size: { headline: 9, device: -3 } }, 1).size.device, 0.75);
  assert.deepEqual(normalizePlan({ size: "big" }, 1).size, { headline: 1, device: 1 });
});

test("text and device never collide at any size factor", () => {
  for (const headline of [0.75, 1, 1.25]) {
    for (const device of [0.75, 0.9, 1.1, 1.25]) {
      for (const height of [2868, 2347, 1760]) {
        const changed = mergePlan(plan, { size: { headline, device }, screens: [{ screen: 1, layout: "full" }, { screen: 3, layout: "statement" }] });
        layouts(changed, height).forEach((layout, index) => {
          const name = `${headline}/${device} at ${height}, ${layout.layout}`;
          assert.ok(layout.text!.top + layout.text!.height <= height, `${name}: text is outside`);
          if (layout.layout === "flip") assert.ok(layout.device.top + layout.device.height <= layout.text!.top, `${name}: overlap`);
          else assert.ok(layout.device.top >= layout.text!.top + layout.text!.height, `${name}: overlap`);
          assert.ok(layout.device.width >= W * 0.28 && layout.device.width <= W, `${name}: device is ${layout.device.width} wide`);
          assert.ok(composeScreen(changed, index, layout).includes("<ff-device"));
        });
      }
    }
  }
});

test("the answer to a request about the set is read safely", () => {
  assert.equal(readRevision(null, 3), null);
  assert.equal(readRevision({ palette: {} }, 3), null);
  assert.deepEqual(readRevision({ changes: {}, edits: [], reply: "" }, 3), { changes: null, edits: [], reply: "" });
  assert.deepEqual(readRevision({ changes: { palette: {}, screens: [], finish: null }, reply: "Done \u2014 it is bolder" }, 3), { changes: null, edits: [], reply: "Done, it is bolder" });
  const revision = readRevision(
    {
      changes: { palette: { accent: "#ff0000" }, backdrop: [] },
      edits: [{ screen: 2, request: " Turn the device a little " }, { screen: 0, request: "x" }, { screen: 4, request: "x" }, { screen: 1.5, request: "x" }, { screen: 1 }, "x"],
      reply: 5,
    },
    3
  )!;
  assert.deepEqual(revision, { changes: { palette: { accent: "#ff0000" }, backdrop: [] }, edits: [{ index: 1, request: "Turn the device a little" }], reply: "" });
});

test("a picture changed by hand gets the same change as a request", () => {
  assert.equal(followRequest("Warmer", plan, plan, 0), null);
  const warmer = mergePlan(plan, { palette: { paper: "#ffe9c9" }, fonts: { display: "Fraunces" } });
  const request = followRequest("Warmer, please", plan, warmer, 0)!;
  assert.match(request, /Warmer, please/);
  assert.match(request, /background #ffe9c9/);
  assert.match(request, /headline font 'Fraunces'/);
  // The second picture has the dark background, so only the font concerns it.
  assert.doesNotMatch(followRequest("Warmer", plan, warmer, 1)!, /background/);
  assert.equal(followRequest("Warmer", plan, mergePlan(plan, { screens: [{ screen: 2, headline: "New words" }] }), 0), null);
});

test("the request, the plan and the choices all reach the model", () => {
  const { system, user } = revisePrompt({ request: "Bigger text", plan, brief: "A plant app", options: { noShadows: true }, device: "iphone", canvasWidth: W, canvasHeight: H });
  assert.doesNotMatch(system, /\{(min|max|layouts|height|fonts)\}/);
  assert.match(system, /218 high/);
  for (const part of [/Bigger text/, /A plant app/, /No shadows/, /"headline":"Know every plant by heart"/, /with 3 pictures/]) assert.match(user, part);
});
