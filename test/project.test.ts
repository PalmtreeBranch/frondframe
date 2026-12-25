import assert from "node:assert/strict";
import { cp, mkdir, readdir, readFile, symlink, truncate, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { foldScreen } from "../src/core/finish.ts";
import { encodeRgbPng } from "../src/core/png.ts";
import { normalizePlan } from "../src/core/plan.ts";
import { insidePath, listPictures, readPicture, writeInside } from "../src/files.ts";
import { chooseFolder, formatProject, openProject, parseProject, readLanguage, readSize, readStyle } from "../src/project.ts";
import { buildSet, planNotes, textsOf, translateSet, translationNotes, type Material } from "../src/set.ts";
import { paint, PLAN } from "./helpers.ts";
import { EXAMPLE, failsWith, SHOTS, tempFolder } from "./support.ts";

const png = (width: number, height: number) => encodeRgbPng(new Uint8Array(width * height * 4).fill(200), width, height);

test("a project survives being written and read", async () => {
  const source = await readFile(path.join(EXAMPLE, "frondframe.json"), "utf8");
  const data = parseProject(source);
  assert.deepEqual(parseProject(formatProject(data)), data);
  assert.deepEqual(JSON.parse(formatProject(data)), JSON.parse(source));
  // One line per shape and per short text, so that changes are easy to follow.
  assert.match(formatProject(data), /\n {6}\{ "kind": "circle", "x": 100/);
});

test("a broken project says what is wrong", () => {
  const good = { version: 1, device: "iphone", dimensions: "1320x2868", screenshots: ["a.png"] };
  assert.equal(parseProject(JSON.stringify(good)).language, "en-US");
  assert.throws(() => parseProject("{"), failsWith("project_unreadable"));
  assert.throws(() => parseProject(JSON.stringify({ ...good, version: 2 })), failsWith("project_too_new", /Update/));
  assert.throws(() => parseProject(JSON.stringify({ ...good, dimensions: "10x10" })), failsWith("project_invalid", /dimensions/));
  assert.throws(() => parseProject(JSON.stringify({ ...good, screenshots: [] })), failsWith("project_invalid", /screenshots/));
});

test("nothing outside of a project is read or written", async (t) => {
  const folder = await tempFolder(t);
  const set = path.join(folder, "set");
  await cp(EXAMPLE, set, { recursive: true });
  await writeFile(path.join(folder, "secret.png"), await png(400, 800));
  await openProject(set);
  await openProject(path.join(set, "frondframe.json"));

  const data = JSON.parse(await readFile(path.join(set, "frondframe.json"), "utf8"));
  const tryWith = async (screenshot: string) => {
    await writeFile(path.join(set, "frondframe.json"), JSON.stringify({ ...data, screenshots: [screenshot, ...data.screenshots.slice(1)] }));
    return openProject(set);
  };
  await assert.rejects(tryWith("../secret.png"), failsWith("outside_folder"));
  await assert.rejects(tryWith(path.join(folder, "secret.png")), failsWith("outside_folder"));
  await assert.rejects(tryWith("C:\\secret.png"), failsWith("outside_folder"));
  await symlink(path.join(folder, "secret.png"), path.join(set, "screenshots/link.png"));
  await assert.rejects(tryWith("screenshots/link.png"), failsWith("outside_folder"));

  await assert.rejects(writeInside(set, "../out.txt", "x"), failsWith("outside_folder"));
  await symlink(folder, path.join(set, "away"));
  await assert.rejects(writeInside(set, "away/out.txt", "x"), failsWith("outside_folder"));
  assert.equal(await insidePath(set, "not/there/yet.png"), path.join(set, "not/there/yet.png"));
  await writeInside(set, "deep/down/file.txt", "one");
  await writeInside(set, "deep/down/file.txt", "two");
  assert.equal(await readFile(path.join(set, "deep/down/file.txt"), "utf8"), "two");
  assert.deepEqual(await readdir(path.join(set, "deep/down")), ["file.txt"], "no draft is left behind");
  await assert.rejects(openProject(folder), failsWith("project_not_found"));
});

test("only real, portrait pictures of a sensible size are read", async (t) => {
  const folder = await tempFolder(t);
  const file = (name: string) => path.join(folder, name);
  await writeFile(file("fake.png"), "not a picture");
  await writeFile(file("notes.txt"), "hello");
  await writeFile(file("wide.png"), await png(800, 400));
  await writeFile(file("tiny.png"), await png(100, 200));
  await writeFile(file("huge.png"), await png(400, 800));
  await truncate(file("huge.png"), 26 * 1024 * 1024);
  for (const [name, code] of [["fake.png", "not_a_picture"], ["notes.txt", "not_a_picture"], ["wide.png", "landscape_picture"], ["tiny.png", "picture_size"], ["huge.png", "picture_too_large"]]) {
    await assert.rejects(readPicture(file(name!)), failsWith(code!), name);
  }
  await assert.rejects(listPictures([file("missing.png")]), failsWith("file_not_found", /pasted into a chat/));
  await assert.rejects(listPictures([]), failsWith("no_pictures"));
  const { info } = await readPicture(path.join(SHOTS, "01-today.png"));
  assert.deepEqual([info.type, info.width, info.height], ["png", 1206, 2622]);
});

test("a folder of screenshots is read in the order people number them", async (t) => {
  const folder = await tempFolder(t);
  for (const name of ["10.png", "2.png", "1.png", "notes.txt", ".hidden.png"]) await writeFile(path.join(folder, name), "x");
  assert.deepEqual((await listPictures([folder])).map((file) => path.basename(file)), ["1.png", "2.png", "10.png"]);
  assert.deepEqual(await listPictures(["2.png"], folder), [path.join(folder, "2.png")]);
  await mkdir(path.join(folder, "many"));
  for (let index = 0; index < 11; index += 1) await writeFile(path.join(folder, "many", `${index}.png`), "x");
  await assert.rejects(listPictures([path.join(folder, "many")]), failsWith("too_many_pictures", /10/));
});

test("a new set never lands on top of something else", async (t) => {
  const folder = await tempFolder(t);
  const shot = path.join(folder, "shots/1.png");
  await mkdir(path.dirname(shot));
  assert.equal(await chooseFolder(shot), path.join(folder, "shots/frondframe"));
  await cp(EXAMPLE, path.join(folder, "shots/frondframe"), { recursive: true });
  assert.equal(await chooseFolder(shot), path.join(folder, "shots/frondframe-2"));
  assert.equal(await chooseFolder(shot, "shots/frondframe", folder), path.join(folder, "shots/frondframe-2"));
  assert.equal(await chooseFolder(shot, "new", folder), path.join(folder, "new"));
  assert.equal(await chooseFolder(shot, "shots", folder), path.join(folder, "shots/frondframe-2"), "a folder with other files gets a subfolder");
  await writeFile(path.join(folder, "file"), "x");
  await assert.rejects(chooseFolder(shot, "file", folder), failsWith("not_a_folder"));
});

test("sizes, styles and languages are found by the names people use", () => {
  assert.equal(readSize("1206 x 2622").dimensions, "1206x2622");
  assert.equal(readSize("1206×2622").dimensions, "1206x2622");
  assert.equal(readSize("iPad 13").dimensions, "2064x2752");
  assert.throws(() => readSize("100x100"), failsWith("unknown_size", /1320x2868/));
  assert.equal(readStyle("neo brutalism"), "Neo-Brutalism");
  assert.equal(readStyle("retro"), "Retro / Vintage");
  assert.deepEqual(["minimal", "Brutalist", "neon", "glass", "3D"].map(readStyle), ["Modern Minimalist", "Neo-Brutalism", "Cyberpunk / Neon", "Glassmorphism", "Playful & 3D"]);
  assert.equal(readStyle(""), undefined);
  assert.throws(() => readStyle("baroque"), failsWith("unknown_style", /Editorial/));
  assert.deepEqual(["en", "English", "en_US"].map(readLanguage), ["en-US", "en-US", "en-US"]);
  assert.deepEqual(["de", "German", "de-DE", "Deutsch"].map(readLanguage), ["German", "German", "German", "German"]);
  assert.throws(() => readLanguage("Klingon"), failsWith("unknown_language"));
});

const material: Material[] = PLAN.screens.map(() => ({
  picture: { file: "x.png", bytes: Buffer.alloc(0), info: { type: "png", width: 1206, height: 2622, alpha: false }, modified: 0 },
  pixels: paint(480, 1044, [240, 240, 240], [{ x: 24, y: 200, w: 432, h: 300, color: [255, 255, 255], radius: 20 }]),
  url: "data:image/png;base64,AAAA",
  aspect: 1206 / 2622,
}));
const data = { ...parseProject(JSON.stringify({ version: 1, device: "iphone", dimensions: "1320x2868", screenshots: ["1.png", "2.png", "3.png"] })), plan: normalizePlan(PLAN, 3) };

test("a change by hand carries over to sizes of the same shape", () => {
  const [design, small] = [readSize("1320x2868"), readSize("1206x2622")];
  const own = buildSet(data, design, material).screens[1]!;
  const edited = { ...data, edits: [{ screen: 2, dimensions: "1320x2868", html: foldScreen(own.html).html.replace("Soil moisture, week after week", "Changed by hand") }] };
  const { screens, warnings } = buildSet(edited, small, material);
  assert.deepEqual(screens.map((screen) => screen.byHand), [false, true, false]);
  assert.match(screens[1]!.html, /Changed by hand/);
  assert.equal(screens[1]!.canvasWidth, 1320);
  assert.ok(screens[1]!.canvasHeight * screens[1]!.scale >= small.height, "no gap at the bottom");
  assert.deepEqual(warnings, []);
  // A file somebody broke by hand must not take the set down.
  const broken = buildSet({ ...edited, edits: [{ ...edited.edits[0]!, html: "<p>oops" }] }, design, material);
  assert.equal(broken.screens[1]!.byHand, false);
  assert.match(broken.warnings[0]!, /screen 2/);
});

test("on Android the two phone shapes keep their own changes", () => {
  const android = { ...data, device: "android" as const, dimensions: "1080x1920" };
  const html = foldScreen(buildSet(android, readSize("1080x1920"), material).screens[0]!.html).html;
  const edited = { ...android, edits: [{ screen: 1, dimensions: "1080x1920", html }] };
  const tall = buildSet(edited, readSize("1080x2400"), material);
  assert.equal(tall.screens[0]!.byHand, false);
  assert.match(tall.warnings[0]!, /Screen 1 was changed by hand at another shape/);
});

test("texts appear once, and translations find them again", () => {
  const twice = { ...data, plan: { ...data.plan, screens: data.plan.screens.map((screen) => ({ ...screen, subheadline: "Same words" })) } };
  const { screens } = buildSet(twice, readSize("1320x2868"), material);
  const texts = textsOf(screens);
  assert.deepEqual(texts.map(({ text }) => text), ["Water at the <1>right moment</1>", "Same words", "Know <1>every plant</1> by heart", "Light for <1>each corner</1>"]);
  assert.deepEqual(texts[1]!.screens, [1, 2, 3]);
  assert.equal(new Set(texts.map(({ id }) => id)).size, 4);
  const translated = translateSet(screens, "German", { "Water at the right moment": "Gießen im <1>richtigen Moment</1>", "Same words": "Gleiche Worte" });
  assert.match(translated.screens[0]!.html, /Gießen im <span[^>]*>richtigen Moment<\/span>/);
  assert.match(translated.screens[2]!.html, /Gleiche Worte/);
  assert.match(translated.warnings[0]!, /"Know every plant by heart", "Light for each corner"/);
  assert.equal(translationNotes(texts[0]!, "Gießen").length, 1);
  assert.equal(translationNotes(texts[0]!, "Gießen <1>x</1>").length, 0);
  assert.match(translationNotes(texts[1]!, "y".repeat(80))[0]!, /80 characters/);
});

test("what a plan loses on the way in is said", () => {
  const input = {
    ...PLAN,
    fonts: { display: "Papyrus", text: "Bungee" },
    palette: { ...PLAN.palette, accent: "tomato" },
    screens: [{ ...PLAN.screens[0], emphasis: "somewhere else" }, { ...PLAN.screens[1], layout: "zigzag", headline: "word ".repeat(30) }, { ...PLAN.screens[2], layout: "lift", focus: null }, {}],
  };
  const notes = planNotes(input, normalizePlan(input, 3)).join("\n");
  for (const words of [/4 screens, the set has 3/, /Papyrus is not in the font library/, /accent is "tomato"/, /"somewhere else" does not stand/, /"zigzag"/, /was cut to/, /no usable "focus"/]) assert.match(notes, words);
  assert.deepEqual(planNotes(PLAN, normalizePlan(PLAN, 3)), []);
});

test("malformed file:// URIs fail with FrondFrameError and translation checks ignore tags", async () => {
  const { toAbsolute } = await import("../src/files.ts");
  const { hasTranslation } = await import("../src/set.ts");
  assert.throws(() => toAbsolute("file://not a host/path"), failsWith("bad_path"));
  assert.equal(hasTranslation({ "Water at the right moment": "Gießen im richtigen Moment" }, "Water at the <1>right moment</1>"), true);
  assert.equal(hasTranslation({ "Water at the right moment": "  " }, "Water at the <1>right moment</1>"), false);
});

test("Studio works with an in-memory ProjectStore without writing to disk", async () => {
  const { Studio } = await import("../src/studio.ts");
  const projects = new Map<string, ReturnType<typeof parseProject>>();
  const assets = new Map<string, Awaited<ReturnType<typeof readPicture>>>();
  const outputs = new Map<string, Uint8Array>();
  const memoryStore = {
    resolveLocation: (location: string) => location,
    chooseFolder: async (_first: string, out?: string) => out ?? "mem://proj",
    open: async (location: string) => ({ folder: location, data: structuredClone(projects.get(location)!) }),
    save: async (project: { folder: string; data: ReturnType<typeof parseProject> }) => {
      projects.set(project.folder, structuredClone(project.data));
    },
    storePictures: async (folder: string, pictures: Array<Awaited<ReturnType<typeof readPicture>>>, subfolder = "screenshots") =>
      pictures.map((pic, i) => {
        const key = `${subfolder}/${i + 1}.png`;
        assets.set(`${folder}/${key}`, pic);
        return key;
      }),
    readAsset: async (folder: string, rel: string) => assets.get(`${folder}/${rel}`)!,
    writeOutput: async (folder: string, rel: string, bytes: Uint8Array) => {
      const uri = `${folder}/${rel}`;
      outputs.set(uri, bytes);
      return uri;
    },
    removeOutputs: async () => {},
  };
  const studio = new Studio({ store: memoryStore });
  const { project } = await studio.create({ screenshots: [path.join(SHOTS, "01-today.png")], out: "mem://app" });
  await studio.setPlan(project, { ...PLAN, screens: [PLAN.screens[0]] });
  const saved = await studio.within("mem://app", async (loaded) => {
    assert.equal(loaded.data.screenshots.length, 1);
    return studio.saveDrawing(loaded, loaded.data.language, [{ screen: 1, png: new Uint8Array([1, 2, 3]) }]);
  });
  assert.equal(saved[0]!.file, "mem://app/screens/01.png");
  assert.deepEqual(outputs.get("mem://app/screens/01.png"), new Uint8Array([1, 2, 3]));
});

test("custom local font paths stay inside the project folder", async (t) => {
  const folder = await tempFolder(t);
  const set = path.join(folder, "set");
  await cp(EXAMPLE, set, { recursive: true });
  const file = path.join(set, "frondframe.json");
  const data = JSON.parse(await readFile(file, "utf8"));
  data.plan.fonts.display = "BrandSans";
  data.plan.fonts.displayFile = "../../etc/brand.woff2";
  await writeFile(file, JSON.stringify(data));
  await assert.rejects(openProject(set), failsWith("outside_folder"));

  const { FsProjectStore } = await import("../src/store.ts");
  await assert.rejects(new FsProjectStore().readBytes(set, "fonts/missing.woff2"), failsWith("file_not_found"));
});
