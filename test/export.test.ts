import assert from "node:assert/strict";
import { cp, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { LOCALES } from "../src/core/locales.ts";
import { readImageInfo } from "../src/core/png.ts";
import { exportSet, type ExportInput } from "../src/export.ts";
import { closeStudio, EXAMPLE, EXAMPLE_PLAN, failsWith, SHOTS, studioFor, tempFolder } from "./support.ts";

after(closeStudio);

const filesIn = async (folder: string): Promise<string[]> =>
  (await readdir(folder, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(folder, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();

const copyOfExample = async (t: TestContext) => {
  const studio = await studioFor(t);
  if (!studio) return null;
  const folder = path.join(await tempFolder(t), "set");
  await cp(EXAMPLE, folder, { recursive: true });
  return { studio, folder, write: (input?: ExportInput) => studio.within(folder, (project) => exportSet(studio, project, input)) };
};

test("App Store files stand in one folder per language, at both sizes Apple looks for", async (t) => {
  const set = await copyOfExample(t);
  if (!set) return;
  const { folder, warnings } = await set.write();
  assert.deepEqual(warnings, []);
  const expected = ["de-DE", "en-US"].flatMap((locale) => ["iphone-1206x2622", "iphone-1320x2868"].flatMap((size) => [1, 2, 3].map((screen) => `screenshots/${locale}/${size}_0${screen}.png`)));
  assert.deepEqual(await filesIn(folder), expected);
  for (const file of expected) {
    const { type, width, height, alpha } = readImageInfo(await readFile(path.join(folder, file)))!;
    assert.deepEqual([type, `${width}x${height}`, alpha], ["png", /-(\d+x\d+)_/.exec(file)![1], false], file);
  }
});

test("a second export replaces its own files and leaves others alone", async (t) => {
  const set = await copyOfExample(t);
  if (!set) return;
  const out = path.join(path.dirname(set.folder), "fastlane");
  await set.write({ out, sizes: ["1206x2622"], languages: ["en"] });
  await writeFile(path.join(out, "screenshots/en-US/holiday.png"), "mine");
  await writeFile(path.join(out, "screenshots/en-US/ipad-2064x2752_01.png"), "the iPad set");
  await set.studio.within(set.folder, (project) => set.studio.changePlan(project, { order: [3, 1] }));
  const { warnings } = await set.write({ out, sizes: ["1179x2556"], languages: ["en"] });
  assert.deepEqual(await filesIn(path.join(out, "screenshots/en-US")), ["holiday.png", "ipad-2064x2752_01.png", "iphone-1179x2556_01.png", "iphone-1179x2556_02.png"]);
  assert.match(warnings.join("\n"), /holiday\.png/);
  assert.doesNotMatch(warnings.join("\n"), /ipad-2064/);
});

test("what a store would not take is refused with the reason", async (t) => {
  const set = await copyOfExample(t);
  if (!set) return;
  await assert.rejects(set.write({ sizes: ["1080x1920"] }), failsWith("wrong_device", /1206x2622/));
  await assert.rejects(set.write({ sizes: ["1320x2868", "1290x2796"] }), failsWith("same_display"));
  await assert.rejects(set.write({ sizes: ["100x200"] }), failsWith("unknown_size"));
  await assert.rejects(set.write({ languages: ["French"] }), failsWith("not_translated", /French/));
  const elsewhere = LOCALES.find((locale) => !locale.appStore && locale.googlePlay)!;
  const { groups, warnings } = await set.studio.within(set.folder, (project) => {
    project.data.translations[elsewhere.name] = project.data.translations.German!;
    return exportSet(set.studio, project, { languages: [elsewhere.name] });
  });
  assert.equal(groups.length, 0);
  assert.match(warnings.join("\n"), new RegExp(`The App Store has no listing in ${elsewhere.name}`));
});

test("Google Play files stand where fastlane supply reads them", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const root = await tempFolder(t);
  for (const [device, dimensions, folders] of [
    ["android", "1080x1920", ["phoneScreenshots"]],
    ["android-tablet", "1440x2560", ["sevenInchScreenshots", "tenInchScreenshots"]],
  ] as const) {
    const { project } = await studio.create({ screenshots: [SHOTS], device, out: path.join(root, device) });
    await studio.setPlan(project, EXAMPLE_PLAN);
    const { folder } = await exportSet(studio, project);
    const expected = folders.flatMap((name) => [1, 2, 3].map((screen) => `metadata/android/en-US/images/${name}/${device}-${dimensions}_0${screen}.png`));
    assert.deepEqual(await filesIn(folder), expected);
    const info = readImageInfo(await readFile(path.join(folder, expected[0]!)))!;
    assert.equal(`${info.width}x${info.height}`, dimensions);
  }
  const { project } = await studio.create({ screenshots: [path.join(SHOTS, "01-today.png")], device: "android", out: path.join(root, "one") });
  await studio.setPlan(project, { ...EXAMPLE_PLAN, screens: EXAMPLE_PLAN.screens.slice(0, 1) });
  assert.match((await exportSet(studio, project)).warnings.join("\n"), /Google Play asks for at least 2 pictures, this set has 1/);
});

test("JPEG export writes .jpg files and replaces matching .png files of the same size", async (t) => {
  const set = await copyOfExample(t);
  if (!set) return;
  const out = path.join(path.dirname(set.folder), "fastlane");
  await set.write({ out, sizes: ["1206x2622"], languages: ["en"], format: "png" });
  await set.write({ out, sizes: ["1206x2622"], languages: ["en"], format: "jpeg", quality: 80 });
  const files = await filesIn(path.join(out, "screenshots/en-US"));
  assert.deepEqual(files, ["iphone-1206x2622_01.jpg", "iphone-1206x2622_02.jpg", "iphone-1206x2622_03.jpg"]);
  const info = readImageInfo(await readFile(path.join(out, "screenshots/en-US", files[0]!)))!;
  assert.deepEqual([info.type, info.width, info.height, info.alpha], ["jpeg", 1206, 2622, false]);
});
