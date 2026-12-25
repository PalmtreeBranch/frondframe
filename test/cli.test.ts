import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { run, type Surroundings } from "../src/commands.ts";
import { serverCommand, serverLine, startCommand, updateAdvice } from "../src/start.ts";
import { VERSION } from "../src/version.ts";
import { closeStudio, EXAMPLE, EXAMPLE_PLAN, fakeModel, PROGRAM, ROOT, SHOTS, studioFor, tempFolder } from "./support.ts";

after(closeStudio);

/** Runs a command and keeps what it says. */
const call = async (argv: string[], surroundings: Surroundings = {}) => {
  const out: string[] = [];
  const notes: string[] = [];
  const code = await run(argv, { env: {}, out: (line) => void out.push(line), note: (line) => void notes.push(line), ...surroundings });
  return { code, out: out.join("\n"), notes: notes.join("\n") };
};

const exampleIn = async (t: TestContext) => {
  const cwd = await tempFolder(t);
  await cp(EXAMPLE, path.join(cwd, "set"), { recursive: true });
  return cwd;
};

test("help and version", async () => {
  const manifest = JSON.parse(await readFile(path.join(ROOT, "package.json"), "utf8"));
  assert.equal(VERSION, manifest.version);
  assert.deepEqual(await call(["--version"]), { code: 0, out: VERSION, notes: "" });
  const help = await call([]);
  assert.equal(help.code, 0);
  const names = [...help.out.matchAll(/^ {2}([a-z-]+) {2,}\S/gm)].map((match) => match[1]!);
  assert.deepEqual(names, ["mcp", "mcp-config", "init", "generate", "edit", "translate", "render", "preview", "validate", "sizes", "styles", "layouts", "fonts", "languages", "doctor", "install-browser"]);
  for (const name of names) {
    const about = await call([name, "--help"]);
    assert.equal(about.code, 0);
    assert.match(about.out, new RegExp(`^Usage: frondframe ${name}`));
    assert.deepEqual(await call(["help", name]), about);
  }
});

test("commands to copy start the copy that prints them", async () => {
  const { out } = await call(["mcp", "--help"]);
  const settings = JSON.parse(out.slice(out.indexOf("{"))) as { mcpServers: { frondframe: { command: string; args: string[] } } };
  const { command, args } = settings.mcpServers.frondframe;
  assert.equal(command, "node");
  assert.equal(args[1], "mcp");
  const answer = await new Promise<string>((resolve) => execFile(process.execPath, [args[0]!, "--version"], (_, stdout) => resolve(stdout.trim())));
  assert.equal(answer, VERSION);
  assert.match((await call([])).out, /^Usage: node .*cli\.js"? <command>/m);

  // A copy of the repository, whatever its folder is called
  assert.equal(startCommand("/home/me/frondframe/dist/cli.js", "/home/me/frondframe/dist/cli.js"), "node /home/me/frondframe/dist/cli.js");
  assert.equal(serverLine("/Users/me/My tools/frondframe/dist/cli.js"), 'node "/Users/me/My tools/frondframe/dist/cli.js" mcp');
  assert.equal(serverLine("C:\\Users\\me\\frondframe\\dist\\cli.js"), 'node "C:\\Users\\me\\frondframe\\dist\\cli.js" mcp');
  assert.match(updateAdvice(path.join(ROOT, "dist", "cli.js")), /git pull and npm ci in/);
  // After npm link or npm install --global, frondframe is a command of its own.
  assert.equal(startCommand("/home/me/frondframe/dist/cli.js", "/usr/local/bin/frondframe"), "frondframe");
  // From npm
  const cached = "/home/me/.npm/_npx/1a2b/node_modules";
  assert.equal(startCommand(`${cached}/frondframe/dist/cli.js`, `${cached}/.bin/frondframe`), "npx frondframe");
  assert.deepEqual(serverCommand(`${cached}/frondframe/dist/cli.js`), { command: "npx", args: ["-y", "frondframe", "mcp"] });
  assert.match(updateAdvice(`${cached}/frondframe/dist/cli.js`), /npx -y frondframe@latest/);
});

test("a wrong call ends with 2 and the right usage", async () => {
  for (const [argv, words] of [
    [["paint"], /no command paint/],
    [["render", "--bogus"], /--bogus/],
    [["render"], /Name the project/],
    [["generate"], /Name the screenshots/],
    [["generate", SHOTS, "--variations", "9"], /from 1 to 3/],
    [["generate", SHOTS, "--device", "watch"], /iphone, ipad/],
    [["edit", "set"], /Say what should be different/],
    [["edit", "set", "--screen", "x", "wider"], /--screen takes a number/],
    [["edit", "set", "--reset"], /--reset goes with --screen/],
    [["translate", "set"], /Name the languages/],
  ] as Array<[string[], RegExp]>) {
    const { code, out, notes } = await call(argv);
    assert.equal(code, 2, argv.join(" "));
    assert.equal(out, "");
    assert.match(notes, words);
  }
});

test("a failure ends with 1 and says what to do", async (t) => {
  const cwd = await tempFolder(t);
  for (const [argv, words] of [
    [["render", "nowhere"], /no frondframe\.json/],
    [["generate", "missing.png", "--brief", "x"], /missing\.png/],
    [["generate", SHOTS, "--style", "baroque"], /Editorial/],
    [["generate", SHOTS, "--brief", "x"], /AI_GATEWAY_API_KEY[\s\S]*MCP server/],
  ] as Array<[string[], RegExp]>) {
    const { code, notes } = await call(argv, { cwd });
    assert.equal(code, 1, argv.join(" "));
    assert.match(notes, words);
    assert.doesNotMatch(notes, /\n\s+at /, "no stack trace");
  }
  const doctor = await call(["doctor"], { env: { ...process.env, FRONDFRAME_BROWSER: "/no/browser", OPENAI_API_KEY: "sk-topsecret" } });
  assert.equal(doctor.code, 1);
  assert.match(doctor.out, /Browser +There is no browser at \/no\/browser/);
  assert.match(doctor.out, /OPENAI_API_KEY \(OpenAI\)/);
  assert.doesNotMatch(doctor.out + doctor.notes, /topsecret/);
});

test("lists go to standard output", async () => {
  for (const [name, words] of [["sizes", /1080x1920/], ["styles", /Modern Minimalist/], ["layouts", /flip/], ["fonts", /Bricolage Grotesque/], ["languages", /pt-BR/]] as const) {
    const { code, out, notes } = await call([name]);
    assert.equal(code, 0);
    assert.match(out, words);
    assert.equal(notes, "");
  }
});

test("a reader that leaves early gets no stack trace", async () => {
  const child = spawn(process.execPath, [...PROGRAM, "languages"], { stdio: ["ignore", "pipe", "pipe"] });
  child.stdout.destroy();
  let problems = "";
  child.stderr.on("data", (data) => (problems += data));
  const code = await new Promise((resolve) => child.once("close", resolve));
  assert.equal(code, 141);
  assert.doesNotMatch(problems, /EPIPE|at /);
});

test("render writes the store files and lists them", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const cwd = await exampleIn(t);
  const { code, out, notes } = await call(["render", "set", "--sizes", "1206x2622", "--languages", "de", "--strict"], { studio, cwd });
  assert.equal(code, 0, notes);
  assert.deepEqual(out.split("\n"), [1, 2, 3].map((screen) => path.join("set/export/screenshots/de-DE", `iphone-1206x2622_0${screen}.png`)));
  assert.ok(existsSync(path.join(cwd, "set/screens/01.png")));

  // A long word that does not fit is something to look at.
  const file = path.join(cwd, "set/frondframe.json");
  const data = JSON.parse(await readFile(file, "utf8"));
  delete data.translations.German["Three plants are thirsty today"];
  await writeFile(file, JSON.stringify(data));
  const strict = await call(["render", "set", "--languages", "de", "--sizes", "1206x2622", "--strict"], { studio, cwd });
  assert.equal(strict.code, 1);
  assert.match(strict.notes, /Not translated into German yet/);
});

test("generate plans, translates, draws and shows the cost", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const cwd = await tempFolder(t);
  const model = fakeModel(({ system }) => (system.includes("localize") ? { 1: "Gießen im <1>richtigen Moment</1>", 2: "Drei Pflanzen haben Durst", 3: "Kenne <1>jede Pflanze</1>", 4: "Woche für Woche", 5: "Licht für <1>jede Ecke</1>", 6: "Erst messen, dann wählen" } : EXAMPLE_PLAN));
  const { code, out, notes } = await call(["generate", SHOTS, "--brief", "A plant app.", "--out", "sets", "--variations", "2", "--languages", "de", "--clean-background"], { studio, cwd, createAi: model.createAi });
  assert.equal(code, 0, notes);
  assert.equal(out.split("\n").length, 12);
  assert.ok(out.includes(path.join("sets/2-bold/screens/de-DE/03.png")));
  assert.match(notes, /Used: 4 calls, 4,000 tokens in, 2,000 out, \$0\.040\./);
  assert.doesNotMatch(out + notes, /topsecret/);
  assert.deepEqual([...new Set(model.prompts.map((prompt) => prompt.model))].sort(), ["anthropic/claude-opus-5.6", "anthropic/claude-sonnet-5.6"]);
  const saved = await readFile(path.join(cwd, "sets/1-clear/frondframe.json"), "utf8");
  assert.deepEqual(JSON.parse(saved).options, { cleanBackground: true });
  assert.doesNotMatch(saved, /topsecret/);
  assert.deepEqual((await readdir(path.join(cwd, "sets"))).sort(), ["1-clear", "2-bold"]);
});

test("an answer that is no plan is asked for once more, then given up", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const cwd = await tempFolder(t);
  const model = fakeModel(() => "I would love to help!");
  const { code, notes } = await call(["generate", SHOTS, "--brief", "x", "--out", "set"], { studio, cwd, createAi: model.createAi });
  assert.equal(code, 1);
  assert.equal(model.prompts.length, 2);
  assert.match(notes, /did not answer with a plan[\s\S]*--model/);
  assert.match(notes, /Used: 2 calls/, "what was spent is said all the same");
});

test("edit changes the set through its plan, and one screen by itself", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const cwd = await exampleIn(t);
  const read = async () => JSON.parse(await readFile(path.join(cwd, "set/frondframe.json"), "utf8"));

  const one = fakeModel(({ user }) => /<div[\s\S]*<\/div>/.exec(user)![0].replace("Three plants are thirsty today", "Three plants are waiting"));
  const single = await call(["edit", "set", "--screen", "1", "say waiting"], { studio, cwd, createAi: one.createAi });
  assert.equal(single.code, 0, single.notes);
  assert.equal(single.out, path.join("set/screens/01.png"));
  assert.match((await read()).edits[0].html, /Three plants are waiting/);
  assert.match(single.notes, /Translate again with: node .*cli\.js"? translate/);

  // The screen that was changed by hand gets the same change as an edit of its own.
  const whole = fakeModel(({ system, user }) => (system.includes("art director") ? { changes: { palette: { paper: "#e3efe0" } }, edits: [], reply: "The background is a pale green now." } : /<div[\s\S]*<\/div>/.exec(user)![0]));
  const all = await call(["edit", "set", "a green background"], { studio, cwd, createAi: whole.createAi });
  assert.equal(all.code, 0, all.notes);
  assert.equal(whole.prompts.length, 2);
  assert.match(whole.prompts[1]!.user, /#e3efe0/i);
  assert.equal((await read()).plan.palette.paper, "#e3efe0");
  assert.match(all.notes, /pale green now/);
  assert.equal(all.out.split("\n").length, 3);

  const nothing = await call(["edit", "set", "sing a song"], { studio, cwd, createAi: fakeModel(() => ({ changes: {}, edits: [], reply: "A picture can't sing." })).createAi });
  assert.equal(nothing.code, 0);
  assert.match(nothing.notes, /can't sing\.\nNothing was changed/);

  const back = await call(["edit", "set", "--screen", "1", "--reset"], { studio, cwd });
  assert.equal(back.code, 0, back.notes);
  assert.equal(back.out, path.join("set/screens/01.png"));
  assert.deepEqual((await read()).edits, []);
});

test("translate asks again for what is missing", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const cwd = await exampleIn(t);
  const words = ["Vattna i <1>rätt stund</1>", "Tre växter är törstiga i dag", "Känn <1>varje växt</1> väl", "Hur jorden torkar, vecka för vecka", "Hitta ljus för <1>varje hörn</1>", "Mät först, välj växt sedan"];
  const model = fakeModel(({ user }) => {
    const wanted = Object.keys(JSON.parse(/\{[\s\S]*\}/.exec(user.slice(user.indexOf("The texts")))![0]));
    return Object.fromEntries(wanted.slice(0, 4).map((id) => [id, words[Number(id) - 1]]));
  });
  const { code, out, notes } = await call(["translate", "set", "--languages", "sv"], { studio, cwd, createAi: model.createAi });
  assert.equal(code, 0, notes);
  assert.equal(model.prompts.length, 2);
  assert.equal(out.split("\n")[0], path.join("set/screens/sv/01.png"));
  assert.equal(Object.keys(JSON.parse(await readFile(path.join(cwd, "set/frondframe.json"), "utf8")).translations.Swedish).length, 6);
  assert.doesNotMatch(notes, /Not translated/);
});

test("translate takes screenshots of the app in that language, checked before anything is paid", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const cwd = await exampleIn(t);
  const words = ["Vattna i <1>rätt stund</1>", "Tre växter är törstiga", "Känn <1>varje växt</1>", "Vecka för vecka", "Hitta ljus för <1>varje hörn</1>", "Mät först"];
  const model = fakeModel(() => Object.fromEntries(words.map((text, index) => [index + 1, text])));
  const translate = (...more: string[]) => call(["translate", "set", ...more], { studio, cwd, createAi: model.createAi });
  const [first, second, third] = (await readdir(SHOTS)).sort().map((name) => path.join(SHOTS, name));

  const two = await translate("--languages", "sv", "--images", first!, "--images", second!);
  assert.equal(two.code, 1);
  assert.match(two.notes, /has 3 screens, but 2 screenshots/);
  await writeFile(path.join(cwd, "note.png"), "not a picture");
  assert.equal((await translate("--languages", "sv", "--images", first!, "--images", second!, "--images", "note.png")).code, 1);
  assert.equal((await translate("--languages", "sv,de", "--images", SHOTS)).code, 2);
  assert.equal(model.prompts.length, 0);

  // Another order, so that the pictures can be told apart.
  const { code, notes } = await translate("--languages", "sv", "--images", third!, "--images", second!, "--images", first!);
  assert.equal(code, 0, notes);
  const { localizedScreenshots } = JSON.parse(await readFile(path.join(cwd, "set/frondframe.json"), "utf8"));
  assert.equal(localizedScreenshots.Swedish.length, 3);
  assert.deepEqual(await readFile(path.join(cwd, "set", localizedScreenshots.Swedish[0])), await readFile(third!));
});

test("validate checks a project without a browser", async (t) => {
  const cwd = await exampleIn(t);
  const ok = await call(["validate", "set", "--strict"], { cwd });
  assert.equal(ok.code, 0, ok.notes);
  assert.match(ok.out, /Valid: 3 screens, 1320x2868, 2 languages, 0 warnings\./);

  const file = path.join(cwd, "set/frondframe.json");
  const data = JSON.parse(await readFile(file, "utf8"));
  delete data.translations.German["Three plants are thirsty today"];
  await writeFile(file, JSON.stringify(data));
  const warn = await call(["validate", "set"], { cwd });
  assert.equal(warn.code, 0);
  assert.match(warn.notes, /Missing German translation/);
  const strict = await call(["validate", "set", "--strict"], { cwd });
  assert.equal(strict.code, 1);

  data.plan = null;
  await writeFile(file, JSON.stringify(data));
  const noPlan = await call(["check", "set"], { cwd });
  assert.equal(noPlan.code, 1);
  assert.match(noPlan.notes, /no plan yet/);

  data.plan = EXAMPLE_PLAN;
  data.options = { noText: true };
  data.translations = { German: {} };
  await writeFile(file, JSON.stringify(data));
  const noTextOk = await call(["validate", "set", "--strict"], { cwd });
  assert.equal(noTextOk.code, 0, noTextOk.notes);

  data.plan = { ...EXAMPLE_PLAN, fonts: { ...(EXAMPLE_PLAN.fonts as Record<string, unknown>), display: "BrandLocal", displayFile: "fonts/missing.woff2" } };
  await writeFile(file, JSON.stringify(data));
  const missingFont = await call(["validate", "set"], { cwd });
  assert.equal(missingFont.code, 1);
  assert.match(missingFont.notes, /Custom font displayFile/);
  assert.doesNotMatch(missingFont.notes, /\n\s+at /);
});

test("render avoids double-rendering design size and edit --size manages aspect-ratio edits", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const cwd = await exampleIn(t);

  // Verify default render only renders (1320x2868, en-US) once.
  const calls: string[] = [];
  const origRender = studio.render.bind(studio);
  studio.render = (async (project, opts) => {
    calls.push(`${opts?.size?.dimensions ?? project.data.dimensions}:${opts?.language ?? project.data.language}`);
    return origRender(project, opts);
  }) as typeof studio.render;
  try {
    const res = await call(["render", "set"], { studio, cwd });
    assert.equal(res.code, 0, res.notes);
    assert.equal(calls.filter((entry) => entry === "1320x2868:en-US").length, 1, `unexpected calls: ${calls.join(", ")}`);
  } finally {
    studio.render = origRender;
  }

  // --size without --screen is rejected.
  assert.equal((await call(["edit", "set", "--size", "1206x2622", "move"])).code, 2);

  // Android project: edit and reset a 1080x2400 override separately from 1080x1920 design size.
  const file = path.join(cwd, "set/frondframe.json");
  const android = JSON.parse(await readFile(file, "utf8"));
  android.device = "android";
  android.dimensions = "1080x1920";
  await writeFile(file, JSON.stringify(android));
  const model = fakeModel(({ user }) => /<div[\s\S]*<\/div>/.exec(user)![0].replace("Three plants are thirsty today", "Tall variant"));
  const edited = await call(["edit", "set", "--screen", "1", "--size", "1080x2400", "tall text"], { studio, cwd, createAi: model.createAi });
  assert.equal(edited.code, 0, edited.notes);
  assert.equal(JSON.parse(await readFile(file, "utf8")).edits[0].dimensions, "1080x2400");
  const reset = await call(["edit", "set", "--screen", "1", "--size", "1080x2400", "--reset"], { studio, cwd });
  assert.equal(reset.code, 0, reset.notes);
  assert.deepEqual(JSON.parse(await readFile(file, "utf8")).edits, []);
});

test("mcp-config prints ready-to-paste snippets for every client", async () => {
  const all = await call(["mcp-config"]);
  assert.equal(all.code, 0);
  for (const label of ["Claude Code", "Claude Desktop", "ChatGPT", "GitHub Copilot", "Cursor", "VS Code", "Antigravity"]) {
    assert.ok(all.out.includes(label), `missing ${label}`);
  }
  const remote = await call(["mcp-config", "antigravity", "--http", "https://ff.example/mcp"]);
  assert.equal(remote.code, 0);
  assert.match(remote.out, /"serverUrl": "https:\/\/ff\.example\/mcp"/);
  assert.match(remote.out, /Bearer \$\{FRONDFRAME_MCP_TOKEN\}/);
  assert.equal((await call(["mcp-config", "unknown-client"])).code, 2);
  assert.equal((await call(["mcp-config", "cursor", "--http", "ftp://bad"])).code, 2);
});

test("init creates a valid project with no API key and preview writes PNG and HTML galleries", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const cwd = await tempFolder(t);
  await cp(SHOTS, path.join(cwd, "shots"), { recursive: true });
  const initRes = await call(["init", "shots", "--style", "glass", "--brief", "Plant care"], { studio, cwd });
  assert.equal(initRes.code, 0, initRes.notes);
  const project = path.join(cwd, "shots/frondframe");
  const manifest = JSON.parse(await readFile(path.join(project, "frondframe.json"), "utf8"));
  assert.equal(manifest.plan.finish, "glass");
  assert.equal(manifest.plan.screens.length, 3);
  assert.equal(manifest.plan.screens[0].headline, "Today");

  const valid = await call(["validate", project, "--strict"], { studio, cwd });
  assert.equal(valid.code, 0, valid.notes);

  const pngRes = await call(["preview", project, "--width", "240"], { studio, cwd });
  assert.equal(pngRes.code, 0, pngRes.notes);
  const pngFile = path.join(project, "preview.png");
  assert.ok(existsSync(pngFile));
  const { readImageInfo } = await import("../src/core/png.ts");
  assert.equal(readImageInfo(await readFile(pngFile))?.type, "png");

  const htmlRes = await call(["preview", project, "--html"], { studio, cwd });
  assert.equal(htmlRes.code, 0, htmlRes.notes);
  const html = await readFile(path.join(project, "preview.html"), "utf8");
  assert.match(html, /data:image\/png;base64,/);
  assert.match(html, /Today/);
});
