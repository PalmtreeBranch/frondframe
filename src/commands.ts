import { spawn } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { editWithModel, planWithModel, translateWithModel, variationNames } from "./assist.ts";
import { DESIGN_CHOICES, describeTopic, type Topic } from "./catalog.ts";
import type { DesignOptions } from "./core/plan.ts";
import { STORE_LIMITS, type DeviceType } from "./core/sizes.ts";
import { VARIATIONS } from "./core/styles.ts";
import { FrondFrameError, toFrondFrameError } from "./errors.ts";
import { exportSet } from "./export.ts";
import { insidePath, listPictures, readPicture } from "./files.ts";
import { chooseFolder, readLanguage, readSize, readStyle, type Project } from "./project.ts";
import { Ai, configuredProviders, type AiOptions } from "./providers.ts";
import { defaultFontCacheDir, DiskFontCache, Renderer } from "./render.ts";
import { hasTranslation, sameShape } from "./set.ts";
import { serverCommand, serverLine, startCommand } from "./start.ts";
import { Studio } from "./studio.ts";
import { VERSION } from "./version.ts";

/** What the commands may touch. Tests bring their own. */
export type Surroundings = {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  /** Results: paths and tables. */
  out?: (line: string) => void;
  /** Progress, advice and problems. */
  note?: (line: string) => void;
  studio?: Studio;
  createAi?: (options: AiOptions) => Ai;
};

type Context = Required<Omit<Surroundings, "studio">> & { studio: Studio };
type Values = Record<string, string | boolean | Array<string | boolean> | undefined>;
type Command = {
  summary: string;
  usage: string;
  help: string;
  options: NonNullable<ParseArgsConfig["options"]>;
  run: (context: Context, values: Values, words: string[]) => Promise<number>;
};

/** Something is wrong with how the command was called. */
class UsageError extends Error {}

const text = (value: Values[string]): string | undefined => (typeof value === "string" && value.trim() ? value.trim() : undefined);
/** Options that can be repeated and that take commas as well. */
const many = (value: Values[string]): string[] =>
  (Array.isArray(value) ? value : [value]).flatMap((entry) => (typeof entry === "string" ? entry.split(",") : [])).flatMap((entry) => (entry.trim() ? [entry.trim()] : []));

const whole = (value: Values[string], name: string, min: number, max: number): number | undefined => {
  const given = text(value);
  if (given === undefined) return undefined;
  const number = Number(given);
  if (!Number.isInteger(number) || number < min || number > max) throw new UsageError(`--${name} takes a number from ${min} to ${max}, not ${given}.`);
  return number;
};

const MODEL_OPTIONS = { model: { type: "string" }, provider: { type: "string" } } as const;
const MODEL_HELP = `  --model <id>         Model to use instead of the recommended one
  --provider <name>    gateway, openrouter, anthropic, openai, gemini or custom,
                       when more than one key is set`;
const DESIGN_OPTIONS = Object.fromEntries(Object.values(DESIGN_CHOICES).map(({ flag }) => [flag, { type: "boolean" as const }]));
const DESIGN_HELP = Object.values(DESIGN_CHOICES)
  .map(({ flag, text: meaning }) => `  --${flag.padEnd(18)} ${meaning}`)
  .join("\n");

const near = (cwd: string, target: string): string => {
  const relative = path.relative(cwd, target);
  return relative && !relative.startsWith("..") && !path.isAbsolute(relative) ? relative : target;
};

const advise = (context: Context, warnings: string[]): void => [...new Set(warnings)].forEach((warning) => context.note(`Note: ${warning}`));

const openAi = (context: Context, values: Values): Ai => {
  const ai = context.createAi({ env: context.env, model: text(values.model), provider: text(values.provider), log: context.note });
  return ai;
};

const oneProject = (words: string[]): string => {
  if (words[0]) return words[0];
  throw new UsageError("Name the project: the folder with frondframe.json in it.");
};

const generate: Command = {
  summary: "Design a set with a model, on your own API key",
  usage: "frondframe generate <screenshots or folder> --brief <text> [options]",
  help: `Looks at your screenshots, writes a plan with a model and draws the set.
Uses the first key it finds: AI_GATEWAY_API_KEY, OPENROUTER_API_KEY,
ANTHROPIC_API_KEY, OPENAI_API_KEY or GEMINI_API_KEY, or your own server through
FRONDFRAME_BASE_URL and FRONDFRAME_MODEL.

Options
  --brief <text>       What the app does, for whom, and every wish about the design
  --images <path>      Screenshots or a folder, also without the option. In the
                       order of the set, up to 10
  --out <folder>       Where the project goes. Default: frondframe next to the
                       screenshots
  --device <name>      iphone, ipad, android or android-tablet. Default: taken from
                       the size of the screenshots
  --size <size>        Store size to design at, see frondframe sizes
  --style <name>       See frondframe styles
  --variations <n>     1 to ${VARIATIONS.length} versions side by side
  --language <name>    Language of the headlines. Default: English (US)
  --languages <list>   Translate into these as well: German,Japanese
${MODEL_HELP}

Design
${DESIGN_HELP}`,
  options: {
    images: { type: "string", multiple: true },
    brief: { type: "string" },
    out: { type: "string" },
    device: { type: "string" },
    size: { type: "string" },
    style: { type: "string" },
    variations: { type: "string" },
    language: { type: "string" },
    languages: { type: "string", multiple: true },
    ...DESIGN_OPTIONS,
    ...MODEL_OPTIONS,
  },
  run: async (context, values, words) => {
    const { studio, cwd, note, out } = context;
    const screenshots = [...(Array.isArray(values.images) ? (values.images as string[]) : []), ...words];
    if (screenshots.length === 0) throw new UsageError("Name the screenshots of your app, or the folder they are in.");
    const device = text(values.device);
    if (device && !["iphone", "ipad", "android", "android-tablet"].includes(device)) throw new UsageError(`--device takes iphone, ipad, android or android-tablet, not ${device}.`);
    const count = whole(values.variations, "variations", 1, VARIATIONS.length) ?? 1;
    const languages = many(values.languages).map(readLanguage);
    const selectedStyle = readStyle(text(values.style));
    const options: DesignOptions = {
      ...(selectedStyle ? { selectedStyle } : {}),
      ...Object.fromEntries(Object.entries(DESIGN_CHOICES).flatMap(([name, { flag }]) => (values[flag] ? [[name, true]] : []))),
    };
    const brief = text(values.brief) ?? "";
    if (!brief) note("Note: Without --brief the model has to guess from the screenshots what your app is for.");

    const files = await listPictures(screenshots, cwd);
    const ai = openAi(context, values);
    // Nobody should pay for a plan that can't be drawn afterwards.
    await studio.renderer.browser();
    const target = await chooseFolder(files[0]!, text(values.out), cwd);
    const versions = count === 1 ? [{ folder: target, name: "" }] : variationNames(count).map(({ folder, name }) => ({ folder: path.join(target, folder), name }));
    note(`${ai.providerName}, ${ai.modelFor("plan")}: planning ${count === 1 ? `a set of ${files.length}` : `${count} versions of ${files.length} screens`}.`);

    const results = await Promise.allSettled(
      versions.map(async ({ folder }, variation) => {
        const { project, warnings } = await studio.create({ screenshots: files, brief, device: device as DeviceType | undefined, dimensions: text(values.size), options, language: text(values.language), out: folder });
        const planned = await planWithModel(studio, project, ai, { variation, variationCount: count });
        const drawings = [await studio.draw(project)];
        for (const language of languages) {
          if (language === project.data.language) continue;
          planned.push(...(await translateWithModel(studio, project, ai, language)));
          drawings.push(await studio.draw(project, { language }));
        }
        return { project, drawings, warnings: [...warnings, ...planned, ...drawings.flatMap((drawing) => drawing.warnings)] };
      })
    );

    const failures: unknown[] = [];
    results.forEach((result, index) => {
      if (result.status === "rejected") return void failures.push(result.reason);
      const { project, drawings, warnings } = result.value;
      note("");
      note(`${versions[index]!.name ? `${versions[index]!.name}: ` : ""}${project.data.plan?.concept || "Done."}`);
      drawings.forEach((drawing) => drawing.screens.forEach(({ file }) => out(near(cwd, file))));
      advise(context, warnings);
    });
    note("");
    if (ai.usage.calls > 0) note(`Used: ${ai.describeUsage()}.`);
    if (failures.length > 0) {
      for (const failure of failures.slice(1)) note(`A version failed: ${toFrondFrameError(failure).message}`);
      throw failures[0];
    }
    const folder = near(cwd, versions[0]!.folder);
    note(`Next: ${startCommand()} edit "${folder}" "what should be different", or ${startCommand()} render "${folder}" for the files the stores take.`);
    return 0;
  },
};

const edit: Command = {
  summary: "Change a set in your own words, on your own API key",
  usage: 'frondframe edit <project> [--screen <n>] "what should be different"',
  help: `Without --screen the request is about the whole set: colors, fonts, words,
sizes, layouts. With --screen it changes that one picture and nothing else.

  frondframe edit frondframe "Warmer colors, and bigger headlines"
  frondframe edit frondframe --screen 2 "Move the phone a little to the right"

Options
  --screen <n>         1 is the first picture
  --size <WxH>         Target store size for this edit (for another aspect ratio)
  --reset              Take back what was changed on --screen, so that it
                       follows the plan again. Needs no key
${MODEL_HELP}`,
  options: { screen: { type: "string" }, size: { type: "string" }, reset: { type: "boolean" }, ...MODEL_OPTIONS },
  run: async (context, values, words) => {
    const { studio, cwd, note, out } = context;
    const at = oneProject(words);
    const request = words.slice(1).join(" ").trim();
    const screen = whole(values.screen, "screen", 1, 10);
    const sizeText = text(values.size);
    const targetSize = sizeText ? readSize(sizeText) : undefined;
    if (targetSize && !screen) throw new UsageError("--size goes with --screen, such as --screen 1 --size 1080x2400.");
    if (values.reset) {
      if (!screen || request) throw new UsageError("--reset goes with --screen and nothing else, such as --screen 2 --reset.");
      return studio.within(
        at,
        async (project) => {
          await studio.writeScreen(project, screen, null, targetSize);
          const designSize = readSize(project.data.dimensions);
          if (!targetSize || sameShape(targetSize, designSize)) {
            const drawing = await studio.draw(project, { only: [screen] });
            drawing.screens.forEach(({ file }) => out(near(cwd, file)));
            advise(context, drawing.warnings);
          } else {
            const rendered = await studio.render(project, { size: targetSize, only: [screen] });
            advise(context, rendered.warnings);
          }
          note(`Screen ${screen}${targetSize ? ` (${targetSize.dimensions})` : ""} follows the plan again.`);
          return 0;
        },
        cwd
      );
    }
    if (!request) throw new UsageError("Say what should be different, in quotes after the project.");
    return studio.within(
      at,
      async (project) => {
        const ai = openAi(context, values);
        await studio.renderer.browser();
        note(`${ai.providerName}, ${ai.modelFor("edit")}: changing ${screen ? `screen ${screen}` : "the set"}.`);
        const { reply, changed, notes } = await editWithModel(studio, project, ai, request, { screen, size: targetSize });
        if (reply) note(reply);
        if (changed.length > 0) {
          const designSize = readSize(project.data.dimensions);
          if (targetSize && !sameShape(targetSize, designSize)) {
            const rendered = await studio.render(project, { size: targetSize, only: changed });
            advise(context, [...notes, ...rendered.warnings]);
          } else {
            const drawing = await studio.draw(project, { only: changed });
            drawing.screens.forEach(({ file }) => out(near(cwd, file)));
            advise(context, [...notes, ...drawing.warnings]);
          }
          await noteOpenTranslations(context, project);
        } else note("Nothing was changed.");
        note(`Used: ${ai.describeUsage()}.`);
        return 0;
      },
      cwd
    );
  },
};

const noteOpenTranslations = async ({ studio, note }: Context, project: Project): Promise<void> => {
  const languages = Object.keys(project.data.translations);
  if (languages.length === 0) return;
  const texts = await studio.texts(project);
  const open = languages.filter((language) => texts.some(({ text: source }) => !hasTranslation(project.data.translations[language]!, source)));
  if (open.length > 0) note(`Note: The words changed. Translate again with: ${startCommand()} translate "${project.folder}" --languages "${open.join(",")}"`);
};

const translate: Command = {
  summary: "Translate a set, on your own API key",
  usage: "frondframe translate <project> --languages German,Japanese",
  help: `Translates the words, draws the set in every language and keeps the
translations in the project. Correct a line by hand in frondframe.json, under
"translations", and draw again with frondframe render.

Options
  --languages <list>   Names or codes, see frondframe languages
  --images <path>      Screenshots of the app in this language, one for each
                       screen. A folder, or repeat it for single files
${MODEL_HELP}`,
  options: { languages: { type: "string", multiple: true }, images: { type: "string", multiple: true }, ...MODEL_OPTIONS },
  run: async (context, values, words) => {
    const { studio, cwd, note, out } = context;
    const at = oneProject(words);
    const languages = [...new Set([...many(values.languages), ...words.slice(1).flatMap((word) => many(word))].map(readLanguage))];
    if (languages.length === 0) throw new UsageError("Name the languages, such as --languages German,Japanese.");
    const images = Array.isArray(values.images) ? (values.images as string[]) : [];
    if (images.length > 0 && languages.length > 1) throw new UsageError("--images shows the app in one language. Translate one language at a time with it.");
    return studio.within(
      at,
      async (project) => {
        // Everything that can be wrong with the files is found before a translation is paid for.
        const files = images.length > 0 ? await listPictures(images, cwd) : [];
        const screens = project.data.screenshots.length;
        if (files.length > 0 && files.length !== screens) {
          throw new FrondFrameError("wrong_number", `The set has ${screens} screens, but ${files.length} screenshots were given.`, "Give one for each screen, in the same order.");
        }
        await Promise.all(files.map(readPicture));
        const screenshots = Object.fromEntries(files.map((file, index) => [index + 1, file]));

        const ai = openAi(context, values);
        await studio.renderer.browser();
        note(`${ai.providerName}, ${ai.modelFor("translate")}: translating into ${languages.join(", ")}.`);
        for (const language of languages) {
          const notes = await translateWithModel(studio, project, ai, language, { screenshots });
          const drawing = await studio.draw(project, { language });
          drawing.screens.forEach(({ file }) => out(near(cwd, file)));
          advise(context, [...notes, ...drawing.warnings].map((warning) => (warning.includes(language) ? warning : `${language}: ${warning}`)));
        }
        note(`Used: ${ai.describeUsage()}.`);
        return 0;
      },
      cwd
    );
  },
};

const render: Command = {
  summary: "Draw a set again and write the files for the stores",
  usage: "frondframe render <project> [options]",
  help: `Draws the set from frondframe.json, in every language it has, and writes the
exact sizes the stores ask for into the folders that fastlane uploads from. Needs
no key. Use it after changing frondframe.json by hand, or in a build script.

Options
  --sizes <list>       Sizes of the same device, such as 1320x2868,1206x2622
  --languages <list>   Only these languages
  --out <folder>       Default: export in the project. Can be your fastlane folder
  --strict             Fail when there is something to look at, for build scripts`,
  options: { sizes: { type: "string", multiple: true }, languages: { type: "string", multiple: true }, out: { type: "string" }, strict: { type: "boolean" } },
  run: async (context, values, words) => {
    const { studio, cwd, note, out } = context;
    return studio.within(
      oneProject(words),
      async (project) => {
        const designSize = readSize(project.data.dimensions);
        let savedDesign = false;
        const result = await exportSet(studio, project, {
          sizes: many(values.sizes),
          languages: many(values.languages),
          out: text(values.out),
          base: cwd,
          onStep: (message, done, total) => note(`${done + 1} of ${total}: ${message}`),
          onRendered: async ({ language, size, screens }) => {
            if (language === project.data.language && size.dimensions === designSize.dimensions && screens.length === project.data.screenshots.length) {
              await studio.saveDrawing(project, language, screens);
              savedDesign = true;
            }
          },
        });
        const warnings = [...result.warnings];
        if (!savedDesign) {
          const drawing = await studio.draw(project);
          warnings.push(...drawing.warnings);
        }
        result.groups.forEach((group) => group.files.forEach((file) => out(near(cwd, file))));
        advise(context, warnings);
        return values.strict && warnings.length > 0 ? 1 : 0;
      },
      cwd
    );
  },
};

const topic = (name: Topic, summary: string): Command => ({
  summary,
  usage: `frondframe ${name}`,
  help: summary,
  options: {},
  run: async ({ out }) => {
    out(describeTopic(name));
    return 0;
  },
});

const doctor: Command = {
  summary: "Check the browser, the fonts and the keys",
  usage: "frondframe doctor",
  help: "Shows what FrondFrame finds on this computer and what is missing.",
  options: {},
  run: async ({ env, studio, out }) => {
    const row = (name: string, value: string) => out(`${name.padEnd(9)} ${value}`);
    row("Version", `FrondFrame ${VERSION}, Node ${process.versions.node}`);
    let healthy = true;
    try {
      const { name, version } = await studio.renderer.browser();
      row("Browser", `${name}, version ${version}`);
    } catch (error) {
      healthy = false;
      const { message, next } = toFrondFrameError(error);
      row("Browser", `${message} ${next}`);
    }
    if (await studio.renderer.fontsReachable()) row("Fonts", "Google Fonts can be reached");
    else {
      healthy = false;
      row("Fonts", "Google Fonts can't be reached, so a stand-in font would be used. Check the connection, or HTTPS_PROXY if you need one");
    }
    const keys = configuredProviders(env);
    row("Own key", keys.length === 0 ? "none is set. Not needed in Claude, Codex, VS Code or Grok Build, only for generate, edit and translate" : keys.map(({ name, keyName }) => (name === keyName || name === "FRONDFRAME_BASE_URL" ? name : `${keyName} (${name})`)).join(", "));
    if (keys.length > 0) {
      try {
        const ai = new Ai({ env });
        row("Models", `${ai.modelFor("plan")} for plans, ${ai.modelFor("edit")} for changes and translations`);
      } catch (error) {
        healthy = false;
        const { message, next } = toFrondFrameError(error);
        row("Models", `${message} ${next}`);
      }
      if ((env.HTTPS_PROXY || env.https_proxy) && env.NODE_USE_ENV_PROXY !== "1") row("Proxy", "HTTPS_PROXY is set. Set NODE_USE_ENV_PROXY=1 too, so that requests to a model go through it (Node 22.21 or newer)");
    }
    return healthy ? 0 : 1;
  },
};

const installBrowser: Command = {
  summary: "Download Chromium, if you have neither Chrome nor Edge",
  usage: "frondframe install-browser [--with-deps]",
  help: `Runs the installer of Playwright, which keeps its own copy of Chromium apart from
your other browsers.

Options
  --with-deps          On Linux: also install the system libraries it needs
  --dry-run            Only show what would be downloaded, and where to`,
  options: { "with-deps": { type: "boolean" }, "dry-run": { type: "boolean" } },
  run: ({ env }, values) => {
    const installer = path.join(path.dirname(createRequire(import.meta.url).resolve("playwright-core/package.json")), "cli.js");
    const args = ["install", "--only-shell", ...(values["with-deps"] ? ["--with-deps"] : []), ...(values["dry-run"] ? ["--dry-run"] : []), "chromium"];
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [installer, ...args], { stdio: "inherit", env });
      child.on("error", reject);
      child.on("close", (code) => resolve(code === 0 ? 0 : 1));
    });
  },
};

const mcp: Command = {
  summary: "Start the MCP server for Claude, Codex, VS Code, Grok Build and others",
  usage: "frondframe mcp",
  help: `Speaks the Model Context Protocol over standard input and output. An assistant
starts this by itself, once you have added it.

Claude Code
  claude mcp add --scope user frondframe -- ${serverLine()}

Codex
  codex mcp add frondframe -- ${serverLine()}

Others, in their settings file
${JSON.stringify({ mcpServers: { frondframe: serverCommand() } }, null, 2).replace(/^/gm, "  ")}`,
  options: {},
  run: async ({ env, cwd, note, studio }) => {
    const [{ createServer }, { StdioServerTransport }] = await Promise.all([import("./mcp.ts"), import("@modelcontextprotocol/sdk/server/stdio.js")]);
    // Standard output belongs to the protocol. A stray line of some library would break it.
    console.log = console.info = console.debug = console.error;
    const server = createServer({ env, base: env.CLAUDE_PROJECT_DIR || cwd, log: note, studio });
    const ended = new Promise<void>((resolve) => ["end", "close"].forEach((event) => process.stdin.once(event, () => resolve())));
    await server.connect(new StdioServerTransport());
    if (process.stdin.isTTY) note(`The MCP server is running and waits for an assistant. Stop it with Ctrl+C. For help: ${startCommand()} --help`);
    await ended;
    await server.close();
    return 0;
  },
};

const validate: Command = {
  summary: "Check a project without starting a browser",
  usage: "frondframe validate <project> [--strict]",
  help: `Checks frondframe.json, screenshot files, plan completeness, translations
and store limits. Needs no browser and no API key.

Options
  --strict             Fail on warnings as well as errors`,
  options: { strict: { type: "boolean" } },
  run: async ({ studio, cwd, out, note }, values, words) => {
    const at = oneProject(words);
    return studio.within(
      at,
      async (project) => {
        const { folder, data } = project;
        const size = readSize(data.dimensions);
        const errors: string[] = [];
        const warnings: string[] = [];

        for (const [index, rel] of data.screenshots.entries()) {
          try {
            const pic = await readPicture(await insidePath(folder, rel));
            if (pic.info.width < size.width * 0.55) {
              warnings.push(`Screenshot ${index + 1} (${rel}) is only ${pic.info.width} px wide and may look soft at ${size.dimensions}.`);
            }
          } catch (error) {
            errors.push(`Screenshot ${index + 1} (${rel}): ${toFrondFrameError(error).message}`);
          }
        }
        for (const [lang, list] of Object.entries(data.localizedScreenshots)) {
          for (const [index, rel] of list.entries()) {
            if (!rel) continue;
            try {
              await readPicture(await insidePath(folder, rel));
            } catch (error) {
              errors.push(`Localized screenshot ${lang} #${index + 1} (${rel}): ${toFrondFrameError(error).message}`);
            }
          }
        }

        const limits = STORE_LIMITS[size.store];
        const count = data.screenshots.length;
        if (count < limits.min) warnings.push(`Store asks for at least ${limits.min} screenshots, this set has ${count}.`);
        if (count > limits.max) warnings.push(`Store takes at most ${limits.max} screenshots, screens ${limits.max + 1} to ${count} would be skipped.`);

        if (!data.plan) {
          errors.push("The project has no plan yet.");
        } else {
          if (data.plan.screens.length !== count) errors.push(`Plan has ${data.plan.screens.length} screens, but there are ${count} screenshots.`);
          const expectedTexts: string[] = [];
          if (!data.options.noText) {
            data.plan.screens.forEach((screen, index) => {
              if (!screen.headline) warnings.push(`Screen ${index + 1} has no headline.`);
              if (screen.headline) expectedTexts.push(screen.headline);
              if (screen.subheadline) expectedTexts.push(screen.subheadline);
            });
          }
          for (const [language, dict] of Object.entries(data.translations)) {
            const missing = expectedTexts.filter((entry) => !hasTranslation(dict, entry));
            if (missing.length > 0) warnings.push(`Missing ${language} translation for: ${missing.slice(0, 4).map((s) => `"${s}"`).join(", ")}${missing.length > 4 ? ", …" : ""}.`);
          }
        }

        for (const error of errors) note(`Error: ${error}`);
        for (const warning of warnings) note(`Warning: ${warning}`);
        const languages = [data.language, ...Object.keys(data.translations)].length;
        if (errors.length === 0) out(`Valid: ${count} ${count === 1 ? "screen" : "screens"}, ${size.dimensions}, ${languages} ${languages === 1 ? "language" : "languages"}, ${warnings.length} ${warnings.length === 1 ? "warning" : "warnings"}.`);
        return errors.length > 0 || (values.strict && warnings.length > 0) ? 1 : 0;
      },
      cwd
    );
  },
};

const COMMANDS: Record<string, Command> = {
  mcp,
  generate,
  edit,
  translate,
  render,
  validate,
  sizes: topic("sizes", "List the sizes the stores accept"),
  styles: topic("styles", "List the design styles"),
  layouts: topic("layouts", "List the layouts of a screen"),
  fonts: topic("fonts", "List the fonts"),
  languages: topic("languages", "List the languages of both stores"),
  doctor,
  "install-browser": installBrowser,
};
const ALIASES: Record<string, string> = { export: "render", locales: "languages", check: "validate" };

const overview = (): string => `FrondFrame ${VERSION}
Turns screenshots of a mobile app into App Store and Google Play pictures.

Usage: ${startCommand()} <command> [options]

${Object.entries(COMMANDS)
  .map(([name, { summary }]) => `  ${name.padEnd(16)} ${summary}`)
  .join("\n")}

frondframe <command> --help shows the options of a command.
Guide: https://github.com/PalmtreeBranch/frondframe`;

const describe = (command: Command): string => `Usage: ${command.usage}\n\n${command.help}`;

/** Runs one command and returns the exit code: 0 for success, 1 for a failure, 2 for a wrong call. */
export const run = async (argv: string[], surroundings: Surroundings = {}): Promise<number> => {
  const {
    env = process.env,
    cwd = process.cwd(),
    out = (line) => void process.stdout.write(`${line}\n`),
    note = (line) => void process.stderr.write(`${line}\n`),
    createAi = (options) => new Ai(options),
  } = surroundings;

  const [first = "", ...rest] = argv;
  if (["--version", "-v", "version"].includes(first)) {
    out(VERSION);
    return 0;
  }
  if (["", "--help", "-h", "help"].includes(first)) {
    const about = COMMANDS[ALIASES[rest[0] ?? ""] ?? rest[0] ?? ""];
    out(about ? describe(about) : overview());
    return 0;
  }
  const command = COMMANDS[ALIASES[first] ?? first];
  if (!command) {
    note(`There is no command ${first}. frondframe --help lists them all.`);
    return 2;
  }

  // The server keeps the browser for a while, so a second request does not wait for it again.
  const fontCache = env.FRONDFRAME_NO_FONT_CACHE === "1" ? undefined : new DiskFontCache(defaultFontCacheDir(env));
  const renderer = surroundings.studio ? undefined : new Renderer({ env, log: note, idleMs: command === mcp ? 5 * 60_000 : 0, ...(fontCache ? { fontCache } : {}) });
  const studio = surroundings.studio ?? new Studio({ env, log: note, renderer });
  try {
    let parsed;
    try {
      parsed = parseArgs({ args: rest, options: { ...command.options, help: { type: "boolean", short: "h" } }, allowPositionals: true, strict: true });
    } catch (error) {
      throw new UsageError((error instanceof Error ? error.message : String(error)).split(". ")[0]!.replace(/\.?$/, "."));
    }
    const values = parsed.values as Values;
    if (values.help) {
      out(describe(command));
      return 0;
    }
    return await command.run({ env, cwd, out, note, createAi, studio }, values, parsed.positionals);
  } catch (error) {
    if (error instanceof UsageError) {
      note(`${error.message}\n\nUsage: ${command.usage}\nMore: frondframe ${first} --help`);
      return 2;
    }
    const { code, message, next } = toFrondFrameError(error);
    note(`Error: ${message}${next ? `\n${next}` : ""}`);
    if (code === "unexpected" && error instanceof Error && !(error instanceof FrondFrameError)) note(error.stack ?? "");
    return 1;
  } finally {
    if (!surroundings.studio) await studio.close();
  }
};
