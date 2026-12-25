import { McpServer, ResourceTemplate } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import path from "node:path";
import { z } from "zod";
import { languageDirection, planWithModel, variationNames } from "./assist.ts";
import { DESIGN_CHOICES, describeTopic, TOPICS } from "./catalog.ts";
import { FONT_LIBRARY } from "./core/fonts.ts";
import { extractJson } from "./core/json.ts";
import { findLocale, LOCALES } from "./core/locales.ts";
import type { DesignOptions } from "./core/plan.ts";
import { editPrompt, planPrompt, translatePrompt } from "./core/prompts.ts";
import { findStoreSize, STORE_LIMITS, STORE_SIZES } from "./core/sizes.ts";
import { DESIGN_STYLES, STYLE_NAMES, VARIATIONS } from "./core/styles.ts";
import { FrondFrameError, toFrondFrameError } from "./errors.ts";
import { exportSet } from "./export.ts";
import { listPictures, MAX_PICTURES } from "./files.ts";
import { previews } from "./preview.ts";
import { chooseFolder, DEFAULT_LANGUAGE, languageName, readLanguage, readSize, readStyle, type Project } from "./project.ts";
import { Ai, configuredProviders } from "./providers.ts";
import { hasTranslation, sameShape } from "./set.ts";
import { Studio, type Drawing } from "./studio.ts";
import { VERSION } from "./version.ts";

/**
 * The MCP server. The assistant on the other side is the designer: it looks at
 * the screenshots, writes the plan and judges the result. This side measures,
 * draws, checks and saves. No API key is involved.
 */

const INSTRUCTIONS = `FrondFrame turns screenshots of a mobile app into finished App Store and Google Play pictures: device frame, headline, background, exact store sizes, translations.

You are the designer, FrondFrame draws. The order of work:
1. design_brief with the paths of the screenshots and what the person says about the app. It returns planning instructions and the screenshots.
2. Write the plan and pass it to create_set. It returns a preview.
3. Look at the preview the way a stranger on a store page would. Improve it with update_plan (words, colors, fonts, layouts) or update_screen (one thing on one screen).
4. If wanted: read_texts, translate, apply_translation, once per language.
5. export_set writes the files for the stores.

Everything about a set is in one project folder. Pass its path as "project". read_set picks up a set from an earlier conversation.
The screenshots have to be files on this computer. Pictures pasted into the chat can't be used: ask for their path.
Only write what is true for the app. Ask the person when you don't know what the app does or for whom it is.`;

export type ServerOptions = {
  studio?: Studio;
  env?: NodeJS.ProcessEnv;
  /** What relative paths are relative to. */
  base?: string;
  log?: (message: string) => void;
  /** Replaced in tests. */
  createAi?: (options: { model?: string }) => Ai;
};

type Extra = {
  signal: AbortSignal;
  _meta?: { progressToken?: string | number };
  sendNotification: (notification: { method: "notifications/progress"; params: { progressToken: string | number; progress: number; total?: number; message?: string } }) => Promise<void>;
};

const lines = (...parts: Array<string | false | null | undefined>): string => parts.filter(Boolean).join("\n\n");
const bullets = (items: string[]): string => items.map((item) => `- ${item}`).join("\n");
const notes = (items: string[]): string | null => (items.length > 0 ? `Look at these points:\n${bullets(items)}` : null);
const image = (jpeg: Uint8Array): CallToolResult["content"][number] => ({ type: "image", data: Buffer.from(jpeg).toString("base64"), mimeType: "image/jpeg" });
const say = (text: string, pictures: Uint8Array[] = [], structuredContent?: Record<string, unknown>): CallToolResult => ({
  content: [{ type: "text", text }, ...pictures.map(image)],
  ...(structuredContent ? { structuredContent } : {}),
});

/** Some assistants send objects as text. */
const looseObject = (value: unknown): unknown => (typeof value === "string" ? (extractJson(value) ?? value) : value);

const project = z.string().min(1).describe("Path of the project folder, as design_brief returned it.");
const screenNumber = z.number().int().min(1).max(MAX_PICTURES);
const dimensions = z.string().optional().describe('A store size of the same device, such as "1080x2400". Leave it out for the size the set is designed at.');
const choices = z
  .object(
    Object.fromEntries(Object.entries(DESIGN_CHOICES).map(([name, { text }]) => [name, z.boolean().optional().describe(text)])) as Record<
      keyof typeof DESIGN_CHOICES,
      z.ZodOptional<z.ZodBoolean>
    >
  )
  .optional();

const newSet = {
  screenshots: z
    .array(z.string().min(1))
    .min(1)
    .max(MAX_PICTURES)
    .describe(`Paths of the app's own screenshots (PNG, JPEG or WebP, portrait), best absolute, in the order the pictures should stand in the store. One folder is fine too. At most ${MAX_PICTURES}.`),
  brief: z
    .string()
    .max(20_000)
    .describe("What the app does, for whom, what makes it different, and every wish about look, words or colors. Use the person's own words and add what you know from the project."),
  device: z.enum(["iphone", "ipad", "android", "android-tablet"]).optional().describe("Leave it out to take it from the size of the screenshots."),
  dimensions: z.string().optional().describe('Store size to design at, such as "1320x2868". Leave it out for the usual size of the device. Other sizes can be exported later.'),
  style: z.string().optional().describe(`One of: ${STYLE_NAMES.join(", ")}. Leave it out when the person has no preference.`),
  options: choices.describe("Only what the person asked for."),
  language: z.string().optional().describe('Language of the headlines, such as "German" or "sv", when the person named one. English (US) when left out. Translations are made later.'),
  folder: z.string().optional().describe("Where to put the project. Left out, it becomes a folder called frondframe next to the first screenshot."),
};

export const createServer = ({ studio: given, env = process.env, base = env.CLAUDE_PROJECT_DIR || process.cwd(), log = () => {}, createAi }: ServerOptions = {}): McpServer => {
  const studio = given ?? new Studio({ env, log, idleMs: 5 * 60_000 });
  const server = new McpServer({ name: "frondframe", title: "FrondFrame", version: VERSION, websiteUrl: "https://frondframe.io" }, { instructions: INSTRUCTIONS });
  // A studio that was handed in belongs to the caller.
  if (!given) server.server.onclose = () => void studio.close();

  /** Every problem comes back as something the assistant can act on. */
  const answer =
    <Input>(run: (input: Input, extra: Extra) => Promise<CallToolResult>) =>
    async (input: Input, extra: unknown): Promise<CallToolResult> => {
      try {
        return await run(input, extra as Extra);
      } catch (error) {
        const { code, message, next } = toFrondFrameError(error);
        if (code === "unexpected") log(error instanceof Error ? (error.stack ?? error.message) : String(error));
        return { isError: true, content: [{ type: "text", text: JSON.stringify({ error: code, message, ...(next ? { next } : {}) }) }] };
      }
    };

  const progress = (extra: Extra) => {
    const progressToken = extra._meta?.progressToken;
    return (message: string, done: number, total?: number): void => {
      if (progressToken !== undefined) void extra.sendNotification({ method: "notifications/progress", params: { progressToken, progress: done, total, message } }).catch(() => {});
    };
  };

  const designOptions = (style: string | undefined, options: DesignOptions = {}): DesignOptions => {
    const selectedStyle = readStyle(style);
    return Object.fromEntries(Object.entries({ selectedStyle, ...options }).filter(([, value]) => value));
  };

  const describeSize = ({ data }: Project): string => {
    const size = findStoreSize(data.dimensions)!;
    return `${size.width} x ${size.height} px, ${size.label}`;
  };

  const drawn = async (drawing: Drawing, title: string, warnings: string[], next: string): Promise<CallToolResult> => {
    const allWarnings = [...new Set([...warnings, ...drawing.warnings])];
    return say(
      lines(title, drawing.screens.map(({ screen, file }) => `${screen}. ${file}`).join("\n"), notes(allWarnings), next),
      await previews(studio.renderer, drawing.screens.map(({ png }) => png)),
      {
        dimensions: drawing.size.dimensions,
        language: drawing.language,
        screens: drawing.screens.map(({ screen, file }) => ({ screen, file })),
        warnings: allWarnings,
      }
    );
  };

  const staleNote = (stale: number[]): string[] =>
    stale.length === 0
      ? []
      : [`Changed by hand before, so the new plan does not show there: screen ${stale.join(", ")}. Bring it along with read_screen and update_screen, or go back to the plan with update_screen and reset.`];

  const JUDGE =
    "The preview shows the screens side by side, about as large as in the store. Check it before you show it: does every headline read at a glance and is it true for its screenshot, is the important part of the app visible, does the set look like this app and no other? " +
    "Fix what is weak with update_plan or update_screen. When the person is happy, call export_set.";

  server.registerTool(
    "list_options",
    {
      title: "List sizes, styles, layouts, fonts and languages",
      description: "What there is to choose from. The planning instructions of design_brief already hold the fonts and layouts, so this is mostly for questions about store sizes, styles and languages.",
      inputSchema: { topic: z.enum(TOPICS).describe("sizes: every size the stores accept. choices: switches such as no shadows.") },
      annotations: { title: "List options", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    answer(async ({ topic }) => {
      const text = describeTopic(topic);
      return say(text, [], { topic, text });
    })
  );

  server.registerTool(
    "design_brief",
    {
      title: "Start a set of store screenshots",
      description:
        "Use this first whenever someone wants App Store or Google Play screenshots, store pictures or a store listing for an app. " +
        "It copies the screenshots into a new project folder and returns the planning instructions together with the screenshots, for you to look at. Next you write the plan and pass it to create_set. " +
        'For several versions to choose from, set "versions".',
      inputSchema: {
        ...newSet,
        versions: z.number().int().min(1).max(VARIATIONS.length).optional().describe(`How many clearly different versions to design. Each gets a project folder and a plan of its own. 1 when left out, ${VARIATIONS.length} at most.`),
      },
      annotations: { title: "Start screenshot set", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    answer(async ({ screenshots, brief, device, dimensions, style, options, language, folder, versions = 1 }) => {
      const input = { screenshots, brief, device, dimensions, options: designOptions(style, options), language, base };
      const created = [];
      if (versions === 1) created.push(await studio.create({ ...input, out: folder }));
      else {
        const parent = await chooseFolder((await listPictures(screenshots, base))[0]!, folder, base);
        for (const { folder: name } of variationNames(versions)) created.push(await studio.create({ ...input, out: path.join(parent, name) }));
      }
      const first = created[0]!.project;
      const { data } = first;
      const size = findStoreSize(data.dimensions)!;
      const count = data.screenshots.length;
      const prompt = planPrompt({
        brief: data.brief,
        screenCount: count,
        device: data.device,
        canvasWidth: size.width,
        canvasHeight: size.height,
        options: data.options,
        ...(language ? languageDirection(data.language) : {}),
      });
      const task =
        versions === 1
          ? `Project: ${first.folder}`
          : `Projects, one per version. Write a plan for each and call create_set once per version. They are shown side by side, so they have to differ clearly:\n${created
              .map(({ project: { folder: at } }, index) => `${index + 1}. ${at}\n   ${VARIATIONS[index]!.name}: ${VARIATIONS[index]!.direction}`)
              .join("\n")}`;
      return say(
        lines(
          `${count} ${count === 1 ? "screenshot" : "screenshots"}, ${describeSize(first)}.`,
          task,
          notes(created[0]!.warnings),
          `Now design. Look closely at the screenshots below (they are also in ${path.join(first.folder, "screenshots")}), then write the plan. "The answer" in these instructions is the "plan" you pass to create_set. Don't print it in the chat; tell the person the idea in a sentence or two instead.`,
          `<instructions>\n${prompt.system}\n\n${prompt.user.split("\n\n").slice(0, -1).join("\n\n")}\n\nExactly ${count} ${count === 1 ? "entry" : "entries"} in "screens".\n</instructions>`,
          !language && 'If you write the words in another language than English (US), name it as "language" when you call create_set, so that they are filed under the right one.'
        ),
        await studio.modelImages(first),
        {
          projects: created.map(({ project: { folder: at } }) => at),
          device: first.data.device,
          dimensions: first.data.dimensions,
          language: first.data.language,
          screenCount: count,
          warnings: created[0]!.warnings,
        }
      );
    })
  );

  server.registerTool(
    "create_set",
    {
      title: "Draw the set from a plan",
      description:
        "Takes the plan you wrote after design_brief, snaps the focus regions to the interface, lays everything out, draws the screens and returns a preview with the paths of the files. " +
        "Unknown fonts, words that are too long and similar slips are repaired and reported. To change a set that exists, use update_plan instead.",
      inputSchema: {
        project,
        plan: z.preprocess(looseObject, z.record(z.string(), z.unknown())).describe('The JSON object from the planning instructions: concept, palette, fonts, type, finish, backdrop and screens, with one entry in screens per screenshot. Optional: "size" as in update_plan.'),
        language: z.string().optional().describe('The language of the words in the plan, such as "German". Needed when it is not the one the set was started with.'),
        replace: z.boolean().optional().describe("Set it to true to start over although screens were changed by hand. Those changes are lost."),
      },
      annotations: { title: "Create screenshot set", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    answer(async ({ project: at, plan, language, replace }) =>
      studio.within(
        at,
        async (set) => {
          if (set.data.edits.length > 0 && !replace) {
            throw new FrondFrameError(
              "has_changes",
              `Screens of this set were changed by hand (${[...new Set(set.data.edits.map((edit) => edit.screen))].join(", ")}). A new plan would drop that.`,
              "Use update_plan to change parts of the set. To start over, ask the person first, then pass replace: true."
            );
          }
          const warnings = await studio.setPlan(set, plan, language);
          return drawn(await studio.draw(set), `Drawn: ${set.data.screenshots.length} screens, ${describeSize(set)}, words in ${languageName(set.data.language)}.`, warnings, JUDGE);
        },
        base
      )
    )
  );

  server.registerTool(
    "read_set",
    {
      title: "Open an existing set",
      description: "Returns the plan, the brief, the choices and the state of a set together with a preview. Use it to go on with a set from an earlier conversation, or before update_plan when you no longer have the plan.",
      inputSchema: { project },
      annotations: { title: "Read screenshot set", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    answer(async ({ project: at }) =>
      studio.within(
        at,
        async (set) => {
          const { data } = set;
          const state = {
            project: set.folder,
            brief: data.brief,
            language: data.language,
            device: data.device,
            dimensions: data.dimensions,
            options: data.options,
            screenshots: data.screenshots,
            changedByHand: data.edits.map(({ screen, dimensions: size }) => ({ screen, dimensions: size })),
            translations: Object.keys(data.translations),
            plan: data.plan,
          };
          if (!data.plan) return say(lines(JSON.stringify(state), "There is no plan yet. Call design_brief again for the planning instructions, or write a plan and pass it to create_set."), await studio.modelImages(set), state);
          const { screens } = await studio.render(set);
          return say(JSON.stringify(state), await previews(studio.renderer, screens.map(({ png }) => png)), state);
        },
        base
      )
    )
  );

  server.registerTool(
    "update_plan",
    {
      title: "Change the set",
      description:
        "Changes words, colors, fonts, layouts, sizes, choices or the order of the screens, and draws the set again. Send only what becomes different. " +
        "Changes made here carry over to every size and language, so prefer it to update_screen whenever the plan can say it.",
      inputSchema: {
        project,
        changes: z
          .preprocess(looseObject, z.record(z.string(), z.unknown()))
          .optional()
          .describe(
            'Parts of the plan, in the same format. "palette", "fonts", "type" and "size" are merged key by key, "backdrop" replaces the whole list, "screens" lists entries with a number: {"palette":{"accent":"#3355ff"},"screens":[{"screen":2,"headline":"Never lose a plant again","emphasis":""}]}. ' +
              '"size" makes things larger or smaller on every screen, from 0.75 to 1.25 with 1 as normal: {"size":{"headline":1.15,"device":0.9}}.'
          ),
        options: choices.describe("Switches to turn on (true) or off (false)."),
        order: z.array(screenNumber).min(1).max(MAX_PICTURES).optional().describe("Current screen numbers in their new order, after the changes above. [2,1,3] swaps the first two, [1,3] takes the second one out."),
      },
      annotations: { title: "Update set plan", readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    },
    answer(async ({ project: at, changes, options, order }) =>
      studio.within(
        at,
        async (set) => {
          if (!changes && !options && !order) throw new FrondFrameError("nothing_to_change", "Nothing was sent to change.", "Pass changes, options or order.");
          const { notes: warnings, stale } = await studio.changePlan(set, { changes, options, order });
          const translated = Object.keys(set.data.translations);
          const texts = translated.length > 0 ? await studio.texts(set) : [];
          const open = translated.filter((language) => texts.some(({ text }) => !hasTranslation(set.data.translations[language]!, text)));
          return drawn(
            await studio.draw(set),
            "Drawn again.",
            [...warnings, ...staleNote(stale), ...(open.length > 0 ? [`The words changed, so these translations need another look: ${open.join(", ")}. Use read_texts and apply_translation.`] : [])],
            "Check the preview, then go on or call export_set."
          );
        },
        base
      )
    )
  );

  server.registerTool(
    "read_screen",
    {
      title: "Read one screen as HTML",
      description: "Returns the HTML of one screen, with slots in place of the device and the screenshot, the rules for changing it, and a preview. Needed before update_screen.",
      inputSchema: { project, screen: screenNumber.describe("1 is the first screen."), dimensions },
      annotations: { title: "Read screen HTML", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    answer(async ({ project: at, screen, dimensions: wanted }) =>
      studio.within(
        at,
        async (set) => {
          const { html, size, byHand } = await studio.readScreen(set, screen, wanted ? readSize(wanted) : undefined);
          const rules = editPrompt({ request: "", html: "", canvasWidth: size.width, canvasHeight: size.height }).system.split("\n").filter((line) => line.startsWith("- "));
          const { screens } = await studio.render(set, { size, only: [screen] });
          return say(
            lines(
              `Screen ${screen}, ${size.width} x ${size.height} px, ${byHand ? "changed by hand" : "as the plan says"}.`,
              html,
              `Rules for update_screen:\n${rules.join("\n")}`
            ),
            await previews(studio.renderer, screens.map(({ png }) => png)),
            { screen, dimensions: size.dimensions, width: size.width, height: size.height, byHand }
          );
        },
        base
      )
    )
  );

  server.registerTool(
    "update_screen",
    {
      title: "Change one screen by hand",
      description:
        "For what the plan can't say: moving, turning or resizing one thing, an extra element, a change to a part of one picture. Send the complete HTML from read_screen with your change in it. " +
        "The result is kept for every size of the same shape, and later changes to the plan no longer reach this screen. With reset it goes back to the plan.",
      inputSchema: {
        project,
        screen: screenNumber.describe("1 is the first screen."),
        html: z.string().max(200_000).optional().describe("The complete HTML of the screen. Leave it out with reset."),
        reset: z.boolean().optional().describe("Drop the changes by hand and follow the plan again."),
        dimensions,
      },
      annotations: { title: "Update screen HTML", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    answer(async ({ project: at, screen, html, reset, dimensions: wanted }) =>
      studio.within(
        at,
        async (set) => {
          if (!html?.trim() && !reset) throw new FrondFrameError("bad_html", "There is no HTML.", "Send the complete HTML of the screen, or reset: true to go back to the plan.");
          const size = wanted ? readSize(wanted) : findStoreSize(set.data.dimensions)!;
          await studio.writeScreen(set, screen, reset ? null : html!, size);
          const title = reset ? `Screen ${screen} follows the plan again.` : `Screen ${screen} is changed.`;
          if (sameShape(size, findStoreSize(set.data.dimensions)!)) return drawn(await studio.draw(set, { only: [screen] }), title, [], "Check the preview.");
          const { screens, warnings } = await studio.render(set, { size, only: [screen] });
          return say(
            lines(`${title} This version is for ${size.dimensions}; export_set writes it.`, notes(warnings)),
            await previews(studio.renderer, screens.map(({ png }) => png)),
            { screen, dimensions: size.dimensions, reset: Boolean(reset), warnings }
          );
        },
        base
      )
    )
  );

  server.registerTool(
    "read_texts",
    {
      title: "Read the words for translation",
      description: "Returns every text of the set once, with an id and the room it has, and the rules for translating it. You translate, then call apply_translation once per language.",
      inputSchema: {
        project,
        languages: z.array(z.string()).max(60).optional().describe('The languages you are going to write, such as ["German","ja"]. They are checked, and you get their exact names.'),
      },
      annotations: { title: "Read translatable texts", readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    answer(async ({ project: at, languages = [] }) =>
      studio.within(
        at,
        async (set) => {
          const names = languages.map(readLanguage);
          const texts = await studio.texts(set);
          if (texts.length === 0) throw new FrondFrameError("no_texts", "This set has no words to translate.", "Export it as it is.");
          const rules = translatePrompt([], "").system.split("\n").filter((line) => line.startsWith("- "));
          const entries = texts.map(({ id, kind, text, limit, screens }) => ({ id, kind, text, limit, screens }));
          return say(
            lines(
              `The words of the set, in ${languageName(set.data.language)}. "limit" is in characters.\n${JSON.stringify(entries)}`,
              names.length > 0 &&
                `Languages:\n${bullets(names.map((name) => { const locale = findLocale(name); return locale ? `${name} (${locale.native}, ${locale.tag})${locale.rtl ? ", written from right to left; the layout follows by itself" : ""}` : name; }))}`,
              `Rules:\n${rules.join("\n")}`,
              set.data.brief && `The app, in its maker's words:\n<brief>\n${set.data.brief.slice(0, 600)}\n</brief>`,
              "Call apply_translation once per language with your texts by id. If the person has screenshots of the app in that language, pass them along."
            ),
            [],
            { language: set.data.language, targetLanguages: names, texts: entries }
          );
        },
        base
      )
    )
  );

  server.registerTool(
    "apply_translation",
    {
      title: "Add a translation",
      description: "Saves your translation of the texts from read_texts, draws the set in that language and returns a preview. Fonts for other scripts and right-to-left layout are handled. Call it again with single ids to improve a text.",
      inputSchema: {
        project,
        language: z.string().min(1).describe('Such as "German", "de-DE" or "pt-BR".'),
        texts: z.preprocess(looseObject, z.record(z.string(), z.string().max(2_000))).describe('Your translations by id: {"1-3f9a":"Gießen im <1>richtigen Moment</1>"}.'),
        screenshots: z
          .preprocess(looseObject, z.record(z.string(), z.string()))
          .optional()
          .describe('Screenshots of the app in this language, by screen number: {"1":"/path/de/today.png"}. Screens without one keep the original screenshot.'),
        preview: z.boolean().optional().describe("Set it to false to skip the picture when you add many languages at once."),
      },
      annotations: { title: "Apply translation", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    answer(async ({ project: at, language, texts, screenshots, preview = true }) =>
      studio.within(
        at,
        async (set) => {
          const name = readLanguage(language);
          const warnings = await studio.translate(set, name, texts, screenshots, base);
          const drawing = await studio.draw(set, { language: name });
          const result = await drawn(drawing, `${name} is drawn.`, warnings, "Check that every line reads well and nothing is cramped. export_set includes all languages.");
          return preview
            ? result
            : { content: result.content.slice(0, 1), ...(result.structuredContent ? { structuredContent: result.structuredContent } : {}) };
        },
        base
      )
    )
  );

  server.registerTool(
    "export_set",
    {
      title: "Write the files for the stores",
      description:
        "Draws the set at the exact pixel sizes of the App Store or Google Play, for every language it has, and writes PNG files into the folders that fastlane uploads from. " +
        "For iPhone it writes the 6.9-inch size and the 6.3-inch size that Apple asks for. The limits of the stores are checked.",
      inputSchema: {
        project,
        sizes: z.array(z.string()).max(12).optional().describe('Store sizes of the same device, such as ["1320x2868","1206x2622"]. Leave it out for the usual ones.'),
        languages: z.array(z.string()).max(60).optional().describe("Leave it out for all languages of the set."),
        folder: z.string().optional().describe("Where to write. Left out, it is the folder export in the project. Can be the fastlane folder of an app; other files in it stay."),
      },
      annotations: { title: "Export store files", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    answer(async ({ project: at, sizes, languages, folder }, extra) =>
      studio.within(
        at,
        async (set) => {
          const design = findStoreSize(set.data.dimensions)!;
          // Another shape is laid out anew, so capture its PNGs during export for previewing.
          const captured = new Map<string, { label: string; pngs: Uint8Array[] }>();
          const result = await exportSet(studio, set, {
            sizes,
            languages,
            out: folder,
            base,
            onStep: progress(extra),
            onRendered: ({ size, language, screens }) => {
              if (!sameShape(size, design) && language === set.data.language && !captured.has(size.id) && captured.size < 2) {
                captured.set(size.id, { label: size.dimensions, pngs: screens.map(({ png }) => png) });
              }
            },
          });
          const reshaped = [...captured.values()];
          const pictures = await Promise.all(reshaped.map(({ pngs }) => previews(studio.renderer, pngs)));
          const total = result.groups.reduce((sum, group) => sum + group.files.length, 0);
          return say(
            lines(
              `${total} files in ${result.folder}:\n${bullets(result.groups.map((group) => `${group.size.label}, ${group.size.dimensions}, ${languageName(group.language)}: ${group.files.length} files in ${path.relative(result.folder, group.folder)}`))}`,
              notes(result.warnings),
              reshaped.length > 0 && `The preview shows ${reshaped.map(({ label }) => label).join(" and ")}, which has another shape than the design.`,
              total > 0 && "The files are PNG without transparency, as the stores ask. They can be uploaded by hand, or with fastlane deliver and supply from this folder."
            ),
            pictures.flat(),
            {
              folder: result.folder,
              totalFiles: total,
              groups: result.groups.map((group) => ({
                store: group.store,
                language: group.language,
                dimensions: group.size.dimensions,
                folder: path.relative(result.folder, group.folder),
                files: group.files.map((file) => path.relative(result.folder, file)),
              })),
              warnings: result.warnings,
            }
          );
        },
        base
      )
    )
  );

  const providers = configuredProviders(env);
  if (providers.length > 0) {
    server.registerTool(
      "generate_set",
      {
        title: "Let another model design the set",
        description:
          `Only when the person asks for it: a model writes the plan on the person's own API key (${providers[0]!.name}), which costs them money, usually 0.1 to 5 US cents per set. ` +
          "Otherwise design the set yourself with design_brief and create_set, which costs nothing extra.",
        inputSchema: { ...newSet, model: z.string().optional().describe("Model id at that provider. Leave it out for the recommended one.") },
        annotations: { title: "Generate set with API key", readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
      },
      answer(async ({ screenshots, brief, device, dimensions, style, options, language, folder, model }, extra) => {
        const ai = createAi ? createAi({ model }) : new Ai({ env, model, log });
        // Nobody should pay for a plan that can't be drawn afterwards.
        await studio.renderer.browser();
        const report = progress(extra);
        report("Reading the screenshots", 0, 3);
        const { project: created, warnings } = await studio.create({ screenshots, brief, device, dimensions, options: designOptions(style, options), language, out: folder, base });
        return studio.within(created.folder, async (set) => {
          report(`${ai.modelFor("plan")} is writing the plan`, 1, 3);
          const planned = await planWithModel(studio, set, ai, { signal: extra.signal });
          report("Drawing", 2, 3);
          return drawn(
            await studio.draw(set),
            `Project: ${set.folder}\nDesigned by ${ai.modelFor("plan")} through ${ai.providerName}: ${ai.describeUsage()}.\nThe idea: ${set.data.plan!.concept || "none given"}`,
            [...warnings, ...planned],
            JUDGE
          );
        });
      })
    );
  }

  server.registerPrompt(
    "store_screenshots",
    {
      title: "Make store screenshots",
      description: "Goes from raw app screenshots to finished App Store or Google Play pictures.",
      argsSchema: {
        screenshots: z.string().describe("Folder or files with the screenshots of the app"),
        app: z.string().optional().describe("What the app does and for whom"),
        languages: z.string().optional().describe("Languages to translate into, such as German, Japanese"),
      },
    },
    ({ screenshots, app, languages }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: lines(
              `Make store screenshots for my app with FrondFrame. The screenshots are here: ${screenshots}`,
              app ? `About the app: ${app}` : "Look in this project for what the app does and for whom, for example in the README or the store texts. Ask me if you find nothing.",
              languages && `Also in these languages: ${languages}`,
              "Start with design_brief. Look at the preview critically and improve the set before you show it to me. Tell me the idea and where the files are, and wait for my opinion before you export."
            ),
          },
        },
      ],
    })
  );

  const jsonResource = (name: string, uri: string, title: string, description: string, value: () => unknown) => {
    server.registerResource(name, uri, { title, description, mimeType: "application/json" }, async (resourceUri) => ({
      contents: [{ uri: resourceUri.href, mimeType: "application/json", text: JSON.stringify(value(), null, 2) }],
    }));
  };

  jsonResource("catalog-styles", "frondframe://catalog/styles", "Design styles", "Available design style presets and art-direction rules.", () => ({ styles: DESIGN_STYLES, variations: VARIATIONS }));
  jsonResource("catalog-sizes", "frondframe://catalog/sizes", "Store sizes", "Accepted App Store and Google Play screenshot dimensions and limits.", () => ({ sizes: STORE_SIZES, limits: STORE_LIMITS }));
  jsonResource("catalog-locales", "frondframe://catalog/locales", "Store locales", "Supported App Store and Google Play languages, BCP 47 tags, RTL flags, and script fonts.", () => ({ default: DEFAULT_LANGUAGE, locales: LOCALES }));
  jsonResource("catalog-fonts", "frondframe://catalog/fonts", "Font library", "Curated Google Fonts available for headlines and body copy.", () => ({ fonts: FONT_LIBRARY }));

  server.registerResource(
    "project-plan",
    new ResourceTemplate("frondframe://project/{folder}/plan", { list: undefined }),
    { title: "Project plan", description: "Reads frondframe.json for an existing project folder (URL-encoded path).", mimeType: "application/json" },
    async (resourceUri, variables) => {
      const raw = Array.isArray(variables.folder) ? variables.folder[0] : variables.folder;
      let folder: string;
      try {
        folder = decodeURIComponent(String(raw ?? ""));
      } catch {
        throw new FrondFrameError("bad_path", `"${String(raw ?? "")}" is not a valid URL-encoded project path.`, "Encode the folder path with encodeURIComponent().");
      }
      const opened = await studio.store.open(folder, base);
      return { contents: [{ uri: resourceUri.href, mimeType: "application/json", text: JSON.stringify(opened.data, null, 2) }] };
    }
  );

  server.registerPrompt(
    "localize_screenshots",
    {
      title: "Localize store screenshots",
      description: "Translates an existing FrondFrame project into one or more store languages.",
      argsSchema: {
        project: z.string().describe("Path of the existing FrondFrame project folder"),
        languages: z.string().describe("Target languages, such as German, Japanese, Arabic"),
        screenshots: z.string().optional().describe("Optional folder or note about localized app screenshots"),
      },
    },
    ({ project: folder, languages, screenshots }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: lines(
              `Localize my FrondFrame screenshot set at ${folder} into: ${languages}.`,
              screenshots && `Localized app screenshots: ${screenshots}`,
              "Start with read_texts to get the text IDs and character limits. Translate idiomatically for each market, preserve numbered styling tags like <1>...</1>, and call apply_translation once per language. Check the previews before finishing."
            ),
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "audit_store_set",
    {
      title: "Audit a store screenshot set",
      description: "Reviews an existing FrondFrame set for copy quality, readability, contrast, layout rhythm, and store policy risks.",
      argsSchema: {
        project: z.string().describe("Path of the existing FrondFrame project folder"),
      },
    },
    ({ project: folder }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: lines(
              `Audit the FrondFrame screenshot set at ${folder}.`,
              "Call read_set first and inspect the preview like a stranger scrolling the App Store or Google Play on a phone.",
              "Check headline clarity, length, emphasis, layout variety, visual hierarchy, readability of the app screen, contrast, and risky store claims (rankings, ratings, prices, promises). Suggest concrete improvements and wait for my approval before changing files."
            ),
          },
        },
      ],
    })
  );

  server.registerPrompt(
    "refresh_style",
    {
      title: "Refresh screenshot style",
      description: "Restyles an existing FrondFrame set while keeping its screenshots and meaning.",
      argsSchema: {
        project: z.string().describe("Path of the existing FrondFrame project folder"),
        style: z.string().describe("Target style or visual direction, e.g. Editorial, Glassmorphism, Modern Minimalist"),
        notes: z.string().optional().describe("Additional wishes for colors, fonts, framing, or tone"),
      },
    },
    ({ project: folder, style, notes: extra }) => ({
      messages: [
        {
          role: "user",
          content: {
            type: "text",
            text: lines(
              `Refresh the visual style of my FrondFrame set at ${folder} to: ${style}.`,
              extra && `Additional notes: ${extra}`,
              "Open the set with read_set, apply the style change with update_plan (palette, fonts, type, finish, backdrop, tone, or layout), and inspect the updated preview before showing me the result."
            ),
          },
        },
      ],
    })
  );

  return server;
};
