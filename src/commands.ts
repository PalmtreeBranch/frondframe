import { spawn } from "node:child_process";
import { readdir, stat, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { parseArgs, type ParseArgsConfig } from "node:util";
import { editWithModel, planWithModel, translateWithModel, variationNames } from "./assist.ts";
import { DESIGN_CHOICES, describeTopic, type Topic } from "./catalog.ts";
import type { DesignOptions } from "./core/plan.ts";
import { STORE_LIMITS, type DeviceType } from "./core/sizes.ts";
import { findStyle, VARIATIONS } from "./core/styles.ts";
import { FrondFrameError, toFrondFrameError } from "./errors.ts";
import { exportSet } from "./export.ts";
import { insidePath, listPictures, readPicture } from "./files.ts";
import { chooseFolder, languageName, readLanguage, readSize, readStyle, type Project } from "./project.ts";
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
  --format <fmt>       png (default) or jpeg
  --quality <1-100>    JPEG quality (default: 88)
  --strict             Fail when there is something to look at, for build scripts`,
  options: {
    sizes: { type: "string", multiple: true },
    languages: { type: "string", multiple: true },
    out: { type: "string" },
    format: { type: "string" },
    quality: { type: "string" },
    strict: { type: "boolean" },
  },
  run: async (context, values, words) => {
    const { studio, cwd, note, out } = context;
    const rawFormat = text(values.format)?.toLowerCase() ?? "png";
    if (rawFormat !== "png" && rawFormat !== "jpeg" && rawFormat !== "jpg") {
      throw new UsageError(`--format takes png or jpeg, not ${rawFormat}.`);
    }
    const format = rawFormat === "png" ? "png" : "jpeg";
    const quality = whole(values.quality, "quality", 1, 100);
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
          format,
          quality,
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
  summary: "Start the MCP server (stdio or Streamable HTTP)",
  usage: "frondframe mcp [--http [--port 3847] [--host 127.0.0.1] [--token <secret>]]",
  help: `Speaks the Model Context Protocol over standard input and output by default.
Pass --http to run as a stateless Streamable HTTP server exposing /mcp and /health.

Options
  --http               Run over Streamable HTTP instead of stdio
  --port <n>           HTTP port (default: 3847)
  --host <addr>        HTTP host (default: 127.0.0.1)
  --token <secret>     Bearer token (fallback: FRONDFRAME_MCP_TOKEN;
                       required when binding a non-loopback host)

Claude Code
  claude mcp add --scope user frondframe -- ${serverLine()}

More clients (including ChatGPT, Copilot, Cursor, VS Code, Antigravity)
  ${startCommand()} mcp-config all

Others, in their settings file
${JSON.stringify({ mcpServers: { frondframe: serverCommand() } }, null, 2).replace(/^/gm, "  ")}`,
  options: { http: { type: "boolean" }, port: { type: "string" }, host: { type: "string" }, token: { type: "string" } },
  run: async ({ env, cwd, note, studio }, values) => {
    if (values.http) {
      const { startMcpHttpServer } = await import("./mcp-http.ts");
      const port = whole(values.port, "port", 0, 65_535) ?? 3847;
      const host = text(values.host) ?? "127.0.0.1";
      const token = text(values.token) ?? env.FRONDFRAME_MCP_TOKEN?.trim();
      const running = await startMcpHttpServer({ env, base: env.CLAUDE_PROJECT_DIR || cwd, log: note, studio, host, port, token });
      note(`FrondFrame MCP listening at ${running.url}`);
      note(`Health check: ${running.healthUrl}`);
      if (token) note("Auth: Bearer token enabled.");
      else note("Auth: loopback-only (pass --token or set FRONDFRAME_MCP_TOKEN to expose remotely).");
      await new Promise<void>((resolve) => {
        const stop = () => resolve();
        process.once("SIGINT", stop);
        process.once("SIGTERM", stop);
      });
      await running.close();
      return 0;
    }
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

const MCP_CLIENTS = ["claude-desktop", "claude-code", "chatgpt", "copilot", "cursor", "vscode", "antigravity"] as const;
type McpClient = (typeof MCP_CLIENTS)[number];

const formatMcpConfig = (client: McpClient, httpUrl?: string): string => {
  const stdio = serverCommand();
  const line = serverLine();
  const remote = httpUrl ? { url: httpUrl, headers: { Authorization: "Bearer ${FRONDFRAME_MCP_TOKEN}" } } : null;
  const snippets: Record<McpClient, () => string> = {
    "claude-code": () =>
      httpUrl
        ? `# Claude Code\nclaude mcp add --transport http --scope user frondframe "${httpUrl}" --header "Authorization: Bearer \${FRONDFRAME_MCP_TOKEN}"`
        : `# Claude Code\nclaude mcp add --scope user frondframe -- ${line}`,
    "claude-desktop": () =>
      `# Claude Desktop (claude_desktop_config.json)\n${JSON.stringify({ mcpServers: { frondframe: httpUrl ? { url: httpUrl, headers: remote!.headers } : stdio } }, null, 2)}`,
    chatgpt: () =>
      httpUrl
        ? `# ChatGPT (Settings -> Connectors -> Add custom MCP server)\nURL: ${httpUrl}\nAuth: Bearer token (value of FRONDFRAME_MCP_TOKEN)`
        : `# ChatGPT (Connectors require Streamable HTTP)\n# Start FrondFrame over HTTP first:\n${startCommand()} mcp --http --host 0.0.0.0 --token <secret>\n# Then add the HTTPS tunnel/URL ending in /mcp under Settings -> Connectors.`,
    copilot: () =>
      `# GitHub Copilot CLI (~/.copilot/mcp-config.json)\n${JSON.stringify({ mcpServers: { frondframe: httpUrl ? { type: "http", ...remote } : { type: "stdio", ...stdio, tools: ["*"] } } }, null, 2)}`,
    cursor: () =>
      `# Cursor (~/.cursor/mcp.json or .cursor/mcp.json)\n${JSON.stringify({ mcpServers: { frondframe: httpUrl ? { type: "http", ...remote } : { type: "stdio", ...stdio } } }, null, 2)}`,
    vscode: () =>
      `# VS Code (.vscode/mcp.json)\n${JSON.stringify({ servers: { frondframe: httpUrl ? { type: "http", ...remote } : { type: "stdio", ...stdio } } }, null, 2)}`,
    antigravity: () =>
      `# Antigravity (~/.gemini/antigravity/mcp_config.json)\n${JSON.stringify({ mcpServers: { frondframe: httpUrl ? { serverUrl: httpUrl, headers: remote!.headers } : stdio } }, null, 2)}`,
  };
  return snippets[client]();
};

const mcpConfig: Command = {
  summary: "Print ready-to-paste MCP config for AI assistants",
  usage: "frondframe mcp-config [client|all] [--http <url>]",
  help: `Prints MCP setup snippets for: ${MCP_CLIENTS.join(", ")}, or all.

Options
  --http <url>         Generate remote Streamable HTTP config (e.g. https://host/mcp)`,
  options: { http: { type: "string" } },
  run: async ({ out }, values, words) => {
    const requested = (words[0] ?? "all").trim().toLowerCase();
    const httpUrl = text(values.http);
    if (httpUrl && (!URL.canParse(httpUrl) || !/^https?:$/.test(new URL(httpUrl).protocol))) {
      throw new UsageError(`--http takes an http:// or https:// URL, not ${httpUrl}.`);
    }
    if (requested === "all") {
      out(MCP_CLIENTS.map((client) => formatMcpConfig(client, httpUrl)).join("\n\n"));
      return 0;
    }
    if (!(MCP_CLIENTS as readonly string[]).includes(requested)) {
      throw new UsageError(`Unknown client "${requested}". Use one of: ${MCP_CLIENTS.join(", ")}, or all.`);
    }
    out(formatMcpConfig(requested as McpClient, httpUrl));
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
          for (const [role, rel] of [
            ["displayFile", data.plan.fonts.displayFile],
            ["textFile", data.plan.fonts.textFile],
          ] as const) {
            if (!rel) continue;
            try {
              if (studio.store.readBytes) await studio.store.readBytes(folder, rel);
              else await insidePath(folder, rel);
            } catch (error) {
              errors.push(`Custom font ${role} (${rel}): ${toFrondFrameError(error).message}`);
            }
          }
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

const titleFromFilename = (file: string, index: number): string => {
  const stem = path
    .basename(file, path.extname(file))
    .replace(/^\d+[-_.\s]*/, "")
    .replace(/[-_]+/g, " ")
    .trim();
  if (!stem) return `Screen ${index + 1}`;
  return stem.charAt(0).toUpperCase() + stem.slice(1);
};

const escapeHtmlText = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const initCommand: Command = {
  summary: "Create a starter project without an API key",
  usage: "frondframe init [dir] [--screenshots <path>] [--brief <text>] [--style <name>] [--device <kind>] [--size <WxH>] [--language <name>] [--out <folder>]",
  help: `Creates a ready-to-render frondframe.json with a starter plan derived from
your screenshots and chosen style. Needs no API key and no browser.

Options
  --screenshots <path> Folder or screenshot files (default: <dir>/screenshots or <dir>)
  --brief <text>       Short description of the app
  --style <name>       Design style preset (see: frondframe styles)
  --device <kind>      iphone, ipad, android or android-tablet
  --size <WxH>         Design canvas size (see: frondframe sizes)
  --language <name>    Language of the headlines (default: en-US)
  --out <folder>       Where to save the new project`,
  options: {
    screenshots: { type: "string" },
    brief: { type: "string" },
    style: { type: "string" },
    device: { type: "string" },
    size: { type: "string" },
    language: { type: "string" },
    out: { type: "string" },
  },
  run: async ({ studio, cwd, out, note }, values, words) => {
    const dir = path.resolve(cwd, words[0] ?? ".");
    let sourcePath = text(values.screenshots);
    if (!sourcePath) {
      const sub = path.join(dir, "screenshots");
      const subEntries = await readdir(sub).catch(() => [] as string[]);
      const hasSubImages = subEntries.some((name) => !name.startsWith(".") && /\.(?:png|jpe?g|webp)$/i.test(name));
      sourcePath = hasSubImages ? sub : dir;
    }
    const styleName = readStyle(text(values.style));
    const style = findStyle(styleName);
    const device = text(values.device) as DeviceType | undefined;
    if (device && !["iphone", "ipad", "android", "android-tablet"].includes(device)) {
      throw new UsageError(`--device takes iphone, ipad, android or android-tablet, not ${device}.`);
    }
    const rawSize = text(values.size);
    const dimensions = rawSize ? readSize(rawSize).dimensions : undefined;
    const { project, warnings } = await studio.create({
      screenshots: [sourcePath],
      brief: text(values.brief) ?? "",
      device,
      dimensions,
      options: styleName ? { selectedStyle: styleName } : {},
      language: text(values.language),
      out: text(values.out) ?? (words[0] ? path.join(dir, "frondframe") : undefined),
      base: cwd,
    });
    const displayFont = style?.fonts[0] ?? "Bricolage Grotesque";
    const starterLayouts = ["hero", "full", "flip"] as const;
    const starterPlan = {
      concept: style ? `${style.name} starter layout for your app.` : "Clean starter layout ready to customize.",
      fonts: { display: displayFont, text: "Inter" },
      type: { weight: 700, case: "sentence", align: "center", emphasis: "color" },
      palette: { paper: "#f4f2ec", ink: "#141614", deep: "#18241e", onDeep: "#f6f5f0", accent: "#2f7d57" },
      finish: styleName === "Glassmorphism" ? "glass" : styleName === "Neo-Brutalism" ? "outline" : styleName === "Cyberpunk / Neon" ? "glow" : "flat",
      backdrop: [],
      screens: project.data.screenshots.map((file, index) => ({
        headline: titleFromFilename(file, index),
        emphasis: "",
        subheadline: "",
        layout: starterLayouts[index % starterLayouts.length],
        tone: index % 2 === 0 ? "paper" : "deep",
        frame: index % 2 === 0 ? "black" : "silver",
        focus: null,
      })),
    };
    await studio.setPlan(project, starterPlan);
    out(near(cwd, project.folder));
    warnings.forEach((warning) => note(`Warning: ${warning}`));
    note(`Created ${project.data.screenshots.length} ${project.data.screenshots.length === 1 ? "screen" : "screens"} at ${project.data.dimensions}.`);
    note(`Next: ${startCommand()} validate "${near(cwd, project.folder)}" && ${startCommand()} render "${near(cwd, project.folder)}"`);
    return 0;
  },
};

const previewCommand: Command = {
  summary: "Render a side-by-side contact sheet PNG or HTML gallery",
  usage: "frondframe preview [project] [--language <name>] [--size <WxH>] [--width <px>] [--html] [--out <file>]",
  help: `Renders all screens of a project side-by-side into a single PNG contact sheet
for quick review and pull requests, or a self-contained HTML gallery with --html.

Options
  --language <name>    Preview a translated language (default: source language)
  --size <WxH>         Store size to preview (default: design size)
  --width <px>         Width per screen in the contact sheet (default: 420)
  --html               Write a self-contained HTML gallery instead of a PNG sheet
  --out <file>         Output file path (default: <project>/preview.png or preview.html)`,
  options: {
    language: { type: "string" },
    size: { type: "string" },
    width: { type: "string" },
    html: { type: "boolean" },
    out: { type: "string" },
  },
  run: async (context, values, words) => {
    const { studio, cwd, out, note } = context;
    const at = words[0] ?? ".";
    const width = whole(values.width, "width", 120, 1400) ?? 420;
    const asHtml = Boolean(values.html);
    return studio.within(
      at,
      async (project) => {
        const size = text(values.size) ? readSize(text(values.size)!) : readSize(project.data.dimensions);
        const language = text(values.language) ? readLanguage(text(values.language)!) : project.data.language;
        const rendered = await studio.render(project, { size, language });
        const target = text(values.out)
          ? path.resolve(cwd, text(values.out)!)
          : path.join(project.folder, asHtml ? "preview.html" : "preview.png");
        const parentExists = await stat(path.dirname(target)).then((s) => s.isDirectory(), () => false);
        if (!parentExists) {
          throw new FrondFrameError("file_not_found", `Output folder ${path.dirname(target)} does not exist.`, "Create the folder first or choose another --out path.");
        }
        if (asHtml) {
          const cards = rendered.screens.map(({ screen, png }) => {
            const planScreen = project.data.plan?.screens[screen - 1];
            const b64 = Buffer.from(png).toString("base64");
            const headline = escapeHtmlText(planScreen?.headline || `Screen ${screen}`);
            const sub = escapeHtmlText(planScreen?.subheadline || "");
            return `<figure style="margin:0;background:#fff;border:1px solid #e5e7eb;border-radius:14px;padding:12px;display:flex;flex-direction:column;gap:8px"><img src="data:image/png;base64,${b64}" alt="Screen ${screen}" style="width:100%;height:auto;border-radius:8px;display:block"><figcaption style="font-size:13px;color:#111827"><strong>${screen}. ${headline}</strong>${sub ? `<div style="color:#6b7280;margin-top:2px">${sub}</div>` : ""}</figcaption></figure>`;
          });
          const title = `FrondFrame Preview — ${languageName(language)} (${size.dimensions})`;
          const doc = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtmlText(title)}</title></head><body style="margin:0;padding:32px;background:#f5f5f4;font-family:system-ui,-apple-system,sans-serif"><header style="margin-bottom:24px"><h1 style="margin:0;font-size:20px">${escapeHtmlText(title)}</h1><p style="margin:4px 0 0;color:#6b7280;font-size:14px">${rendered.screens.length} screens · ${escapeHtmlText(project.data.plan?.concept || "")}</p></header><main style="display:grid;grid-template-columns:repeat(auto-fill,minmax(260px,1fr));gap:18px;align-items:start">${cards.join("")}</main></body></html>\n`;
          await writeFile(target, doc, "utf8");
        } else {
          const sheet = await studio.renderer.sheet(rendered.screens.map(({ png }) => png), { width, gap: 16, format: "png" });
          await writeFile(target, sheet);
        }
        out(near(cwd, target));
        advise(context, rendered.warnings);
        note(`Preview saved (${rendered.screens.length} screens, ${languageName(language)}, ${size.dimensions}).`);
        return 0;
      },
      cwd
    );
  },
};

const COMMANDS: Record<string, Command> = {
  mcp,
  "mcp-config": mcpConfig,
  init: initCommand,
  generate,
  edit,
  translate,
  render,
  preview: previewCommand,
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
