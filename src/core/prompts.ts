import { DEVICE_FRAME_ATTR } from "./devices.ts";
import { FONT_LIBRARY } from "./fonts.ts";
import { LAYOUTS } from "./layout.ts";
import { SIZE_RANGE, surfaceColors, type DesignOptions, type SetPlan } from "./plan.ts";
import { deviceNoun, type DeviceType } from "./sizes.ts";
import { AUTO_STYLE, findStyle, VARIATIONS } from "./styles.ts";
import { type TextUnit } from "./text.ts";
import { findLocale } from "./locales.ts";

/** What to send to a model. Providers differ only in how they wrap this. */
export type Prompt = { system: string; user: string };

const list = (items: string[]): string => items.map((item) => `- ${item}`).join("\n");

const optionRules = (options: DesignOptions, device: DeviceType): string[] => {
  const noun = deviceNoun(device);
  return [
    ...(options.noText ? ["No text at all. Leave headline and subheadline empty."] : []),
    ...(options.avoidCropping ? [`Show the whole ${noun} on every screen. Use only the "full" and "flip" layouts.`] : []),
    ...(options.avoidCovering || options.noBadges ? [`Nothing may cover the ${noun}. Do not use the "lift" layout.`] : []),
    ...(options.cleanBackground ? ["Plain backgrounds. Leave the backdrop empty."] : []),
    ...(options.noShadows ? ["No shadows and no glow."] : []),
    ...(options.largeTypography ? ["Very large headlines. Keep them to two to four short words."] : []),
    ...(options.monochrome ? ["One hue only. Every color is a tint or shade of the same hue."] : []),
  ];
};

// ---------------------------------------------------------------------------
// 1. The plan for a whole set
// ---------------------------------------------------------------------------

const PLAN_SYSTEM = `You are the art director for app store screenshots. You look at the screens of one app and decide how the whole set should look and what each picture says. You answer with one JSON object and nothing else.

HOW THE SET IS SEEN
People scroll a store page on their phone and give it about two seconds. The first three pictures show without a tap, each about as wide as a thumb. A picture works when its headline reads at that size, one thing in it is clearly the most important, and the set could only belong to this app.

THE ANSWER
{
  "concept": string,          one sentence: the visual idea and why it suits this app
  "palette": { "paper": hex, "ink": hex, "deep": hex, "onDeep": hex, "accent": hex },
  "fonts": { "display": string, "text": string },
  "type": { "weight": number, "case": "sentence" | "upper", "align": "left" | "center", "emphasis": "none" | "color" | "marker" | "underline" | "italic" },
  "finish": "flat" | "outline" | "glass" | "glow",
  "backdrop": [ up to 4 shapes ],
  "screens": [ one per screenshot, in the given order:
    { "headline": string, "emphasis": string, "subheadline": string, "layout": string, "tone": "paper" | "deep" | "accent", "frame": "black" | "silver", "focus": null | { "label": string, "x": number, "y": number, "width": number, "height": number } }
  ]
}

COLOR
Start from the app itself. The accent is the color of its main button, chart or icon, made a little stronger or calmer if that helps. "paper" is the light background with "ink" on it, "deep" the dark background with "onDeep" on it. Let both lean towards the accent or its opposite instead of using plain white, black or gray. The app's own screen has to stand out from the background behind it: a white app on a white background disappears, a dark app on black does too.
Tone decides which background a screen gets. Plan it as a rhythm across the set, for example light, dark, light, accent, and use the strongest tone where the strongest message is.

TYPE
Pick one display face with the character this app needs and one quiet face for the second line. They may be the same. Use only these names:
{fonts}
"emphasis" is how one or two words in each headline stand out. A serif with one colored italic word is what most generated sets fall back on; choose it only when the app is truly about reading, craft or luxury. "underline" and "marker" suit direct, active apps, "color" suits most, and "none" is right when the headline is strong enough.

WORDS
The headline says what the person gets, in words they would use themselves, and it must be true for the screenshot it stands above. Two to six words, 16 to 32 characters, so that it fills two lines. The first screen carries the main promise of the app; after that one benefit per screen, most important first. Vary how the headlines begin.
The second line adds something the headline does not say, in at most 48 characters. Leave it empty when it would only repeat.
"emphasis" repeats one to three words exactly as they stand in the headline.
Sentence case, no full stop, no exclamation mark, no emoji, no dash. Write in the language of the app's own interface unless the brief asks for another one.
Do not write feature names as headlines, and leave out filler such as effortless, seamless, all-in-one, unlock, elevate, supercharge, next level, game changer. Never invent numbers, ratings, awards, rankings, prices, quotes, medical promises or comparisons, and never tell people to download. Stores reject such pictures.

LAYOUT
{layouts}
Open with "hero" or "statement". Never use one layout more than twice in a row, and give a set of five or more at least three different layouts. If the part that matters sits low on the screenshot, "flip" or "lift" shows it better than "hero", which cuts the bottom.

FOCUS
The one part of the screenshot that proves the headline: a card, a chart, a group of controls. Give its box in percent of that screenshot, measured from the top left, and take the whole component: from the top edge of the card to its bottom edge, with its title and every control in it. Usually 60 to 100 wide and 8 to 35 high. Use null when nothing stands out or you cannot tell where it ends. Never choose the status bar, the tab bar, or anything that shows a person's name, address or face.

BACKDROP
One strip runs behind the whole set: 100 units wide for every screen and {height} high. A shape that crosses a multiple of 100 continues on the next screen, which makes the set feel like one piece and invites a swipe. Shapes:
  { "kind": "circle", "x": n, "y": n, "r": n, "color": c, "opacity": n }
  { "kind": "ring", "x": n, "y": n, "r": n, "width": n, "color": c, "opacity": n }
  { "kind": "path", "d": svg path, "fill": boolean, "width": n, "color": c, "opacity": n }
"color" is a palette name; a shape in the same color as the background it lies on cannot be seen. Think in large filled areas, not in lines: a horizon, a staircase, a wave, a rising sun, stacked pages, something that says what this app does. Thin lines and small circles behind a device look like leftovers. Filled areas that reach the lower edge must go all the way to y = {height}. One strong shape beats four weak ones, and an empty list beats decoration.

FINISH
"flat" for solid color, "outline" for thick black lines and hard shadows, "glass" for frosted panels over color, "glow" for light on dark.`;

export type PlanInput = {
  /** What the app is and what the person asked for, in their own words. */
  brief: string;
  screenCount: number;
  device: DeviceType;
  canvasWidth: number;
  canvasHeight: number;
  options?: DesignOptions;
  /** 0, 1 or 2 when several versions are made side by side. */
  variation?: number;
  variationCount?: number;
  /** Extra direction for this version. */
  direction?: string;
};

export const planPrompt = (input: PlanInput): Prompt => {
  const { brief, screenCount, device, canvasWidth, canvasHeight, options = {}, variation = 0, variationCount = 1 } = input;
  const style = findStyle(options.selectedStyle);
  const rules = optionRules(options, device);
  const version = variationCount > 1 ? VARIATIONS[variation % VARIATIONS.length] : undefined;
  const system = PLAN_SYSTEM.replace("{fonts}", list(FONT_LIBRARY.map((font) => `${font.family} (${font.kind}): ${font.character}`)))
    .replace("{layouts}", list(Object.entries(LAYOUTS).map(([name, text]) => `"${name}": ${text}`)))
    .replaceAll("{height}", String(Math.ceil((canvasHeight / canvasWidth) * 100)));

  const user = [
    `The brief, in the app maker's own words:\n<brief>\n${brief.trim() || "No description was given. Work out what the app does from its screens."}\n</brief>`,
    `The set: ${screenCount} ${screenCount === 1 ? "picture" : "pictures"} for ${device === "iphone" || device === "ipad" ? "the App Store" : "Google Play"}, ${canvasWidth} x ${canvasHeight} px each, shown on ${device === "ipad" ? "an iPad" : device === "iphone" ? "an iPhone" : device === "android" ? "an Android phone" : "an Android tablet"}. The screenshots are attached in order.`,
    style
      ? `Style: ${style.name}. ${style.direction} Faces that suit it: ${style.fonts.join(", ")}.`
      : `Style: your choice${options.selectedStyle && options.selectedStyle !== AUTO_STYLE ? ` (asked for: ${options.selectedStyle})` : ""}. Decide on one clear direction that fits this app and its audience, and commit to it. Avoid the look every generated set has: a violet to blue gradient, a glowing background, Inter in bold, centered.`,
    ...(version
      ? [`This is version ${variation + 1} of ${variationCount}, shown side by side, so it has to differ clearly from the others. ${version.name}: ${version.direction}`]
      : []),
    ...(input.direction?.trim() ? [`Also: ${input.direction.trim()}`] : []),
    ...(rules.length > 0 ? [`These come first, whatever else is said:\n${list(rules)}`] : []),
    `Answer with the JSON object only, with exactly ${screenCount} ${screenCount === 1 ? "entry" : "entries"} in "screens".`,
  ].join("\n\n");
  return { system, user };
};

// ---------------------------------------------------------------------------
// 2. Changing a whole set through its plan
// ---------------------------------------------------------------------------

const REVISE_SYSTEM = `You are the art director of a finished set of app store screenshots. One JSON plan describes the set, and code draws the pictures from it. The app maker asks for a change. You decide what has to become different in the plan, and answer with one JSON object and nothing else.

{
  "changes": {                 only the keys that become different, or {} when nothing does
    "palette": { }, "fonts": { }, "type": { }, "size": { }, "finish": string,
    "backdrop": [ ],           the complete new list
    "screens": [ { "screen": 2, "headline": string } ]    1 is the first picture; only the keys that change on it
  },
  "edits": [ { "screen": number, "request": string } ],
  "reply": string
}

- Do what is asked wherever it applies, and leave everything else out of the answer. What is left out stays exactly as it is.
- When a request is loose ("make it pop"), make one or two clear changes in the spirit of the set.
- Colors: "paper" is the light background with "ink" on it, "deep" the dark background with "onDeep" on it, "accent" the color of the app. The "tone" of a screen says which of them is its background. The app's own screen has to stand out from the background behind it. Lines and highlights take the accent.
- "type": "weight", "case" ("sentence" or "upper"), "align" ("left" or "center") and "emphasis" ("none", "color", "marker", "underline" or "italic").
- "size": "headline" and "device" are factors, 1 being normal, from {min} to {max}. Use steps of about 0.1.
- "finish": "flat", "outline", "glass" or "glow".
- "frame" of a screen: "black" or "silver".
- "layout" of a screen:
{layouts}
- "backdrop" is one strip behind the whole set: 100 units wide for every screen and {height} high. Keep the format of the shapes in the plan. An empty list means plain backgrounds. Large filled areas work, thin lines and small dots do not.
- "focus" may only become null. You cannot see the screenshots, so never write a new one.
- Fonts, by these names only: {fonts}.
- New words must be true for the screenshot they stand above, two to six words and 16 to 32 characters for a headline, at most 48 for the second line, with no full stop, exclamation mark, emoji or dash. "emphasis" repeats one to three words exactly as they stand in the headline. Never invent numbers, ratings, awards, prices or quotes. Write what the maker dictates word for word.
- "edits" is for what the plan cannot say: moving, turning or resizing one thing by hand, an extra element, a change to only a part of one picture. One entry for every picture it concerns, written so that a designer who sees only that picture knows what to do. Leave it empty when the plan is enough.
- "reply" tells the maker in one or two short sentences what is different now, in the language of the request. No praise, no questions, no words from this instruction such as plan, tone or palette. When neither way can do what is asked, leave "changes" and "edits" empty and say so here.`;

export type ReviseInput = {
  request: string;
  plan: SetPlan;
  brief?: string;
  options?: DesignOptions;
  device: DeviceType;
  canvasWidth: number;
  canvasHeight: number;
};

/** For a request about the whole set. The answer goes through readRevision and mergePlan. */
export const revisePrompt = ({ request, plan, brief = "", options = {}, device, canvasWidth, canvasHeight }: ReviseInput): Prompt => {
  const rules = optionRules(options, device);
  return {
    system: REVISE_SYSTEM.replace("{min}", String(SIZE_RANGE[0]))
      .replace("{max}", String(SIZE_RANGE[1]))
      .replace("{layouts}", list(Object.entries(LAYOUTS).map(([name, text]) => `"${name}": ${text}`)).replace(/^/gm, "  "))
      .replace("{height}", String(Math.ceil((canvasHeight / canvasWidth) * 100)))
      .replace("{fonts}", FONT_LIBRARY.map((font) => font.family).join(", ")),
    user: [
      ...(brief.trim() ? [`The app, in its maker's own words:\n<brief>\n${brief.trim().slice(0, 1500)}\n</brief>`] : []),
      `The plan of the set, with ${plan.screens.length} ${plan.screens.length === 1 ? "picture" : "pictures"}:\n${JSON.stringify(plan, (key, value: unknown) => (key === "lines" ? undefined : value))}`,
      ...(rules.length > 0 ? [`Choices the maker made before. They still hold, unless the request says otherwise:\n${list(rules)}`] : []),
      `The request:\n<request>\n${request.trim()}\n</request>`,
    ].join("\n\n"),
  };
};

export type Revision = {
  /** For mergePlan. Null when the plan stays as it is. */
  changes: Record<string, unknown> | null;
  /** Requests for single screens, for editPrompt. */
  edits: Array<{ index: number; request: string }>;
  reply: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Reads the answer to revisePrompt. Null when it is not one. */
export const readRevision = (value: unknown, screenCount: number): Revision | null => {
  if (!isRecord(value) || !("changes" in value || "edits" in value || "reply" in value)) return null;
  const changes = isRecord(value.changes)
    ? Object.fromEntries(Object.entries(value.changes).filter(([, entry]) => (Array.isArray(entry) ? true : isRecord(entry) ? Object.keys(entry).length > 0 : entry !== null && entry !== "")))
    : {};
  // It never saw the screenshots, so it may take an enlarged part away, but not point at another one.
  if (Array.isArray(changes.screens)) {
    changes.screens = changes.screens.map((entry: unknown) => (isRecord(entry) && entry.focus ? Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "focus")) : entry));
  }
  if (Array.isArray(changes.screens) && changes.screens.length === 0) delete changes.screens;
  const edits = (Array.isArray(value.edits) ? value.edits : []).flatMap((entry: unknown) => {
    const index = isRecord(entry) ? Number(entry.screen) - 1 : -1;
    const request = isRecord(entry) && typeof entry.request === "string" ? entry.request.trim() : "";
    return Number.isInteger(index) && index >= 0 && index < screenCount && request ? [{ index, request }] : [];
  });
  return {
    changes: Object.keys(changes).length > 0 ? changes : null,
    edits,
    reply: typeof value.reply === "string" ? value.reply.replace(/\s*\u2014\s*/g, ", ").trim().slice(0, 600) : "",
  };
};

/**
 * The request for a screen somebody changed by hand. Its plan no longer says how
 * it looks, so it cannot be drawn again: it gets the same change as an edit.
 * Null when nothing that concerns this screen is different.
 */
export const followRequest = (request: string, before: SetPlan, after: SetPlan, index: number): string | null => {
  const was = before.screens[index];
  const now = after.screens[index];
  if (!was || !now) return null;
  const colorsBefore = surfaceColors(before, was.tone);
  const colors = surfaceColors(after, now.tone);
  const facts = [
    ...(colors.background !== colorsBefore.background ? [`background ${colors.background}`] : []),
    ...(colors.ink !== colorsBefore.ink ? [`headline ${colors.ink}`] : []),
    ...(colors.soft !== colorsBefore.soft ? [`second line ${colors.soft}`] : []),
    ...(colors.accent !== colorsBefore.accent ? [`highlighted words ${colors.accent}`] : []),
    ...(after.fonts.display !== before.fonts.display ? [`headline font '${after.fonts.display}'`] : []),
    ...(after.fonts.text !== before.fonts.text ? [`text font '${after.fonts.text}'`] : []),
    ...(after.type.weight !== before.type.weight ? [`headline weight ${after.type.weight}`] : []),
    ...(after.type.align !== before.type.align ? [`text aligned ${after.type.align}`] : []),
    ...(after.type.case !== before.type.case ? [after.type.case === "upper" ? "headline in capitals" : "headline in sentence case"] : []),
    ...(after.size.headline !== before.size.headline ? [`headline ${Math.round((after.size.headline / before.size.headline) * 100)}% of its size`] : []),
    ...(after.size.device !== before.size.device ? [`device ${Math.round((after.size.device / before.size.device) * 100)}% of its size`] : []),
    ...(now.headline !== was.headline ? [`the headline reads "${now.headline}"`] : []),
    ...(now.subheadline !== was.subheadline ? [now.subheadline ? `the second line reads "${now.subheadline}"` : "no second line"] : []),
    ...(now.frame !== was.frame ? [`${now.frame} device frame`] : []),
  ];
  const reshaped = JSON.stringify(after.backdrop) !== JSON.stringify(before.backdrop) || after.finish !== before.finish || now.layout !== was.layout || after.type.emphasis !== before.type.emphasis;
  if (facts.length === 0 && !reshaped) return null;
  return [
    `This picture belongs to a set, and the request is about the whole set: "${request.trim()}"`,
    ...(facts.length > 0 ? [`The other pictures now have: ${facts.join("; ")}.`] : []),
    "Change this one so that it matches, and keep where things stand.",
  ].join("\n");
};

// ---------------------------------------------------------------------------
// 3. Changing a finished screen
// ---------------------------------------------------------------------------

const EDIT_SYSTEM = `You change one app store screenshot, written as HTML, exactly as asked and no further.

- Do what the request says, and keep everything it does not mention as it is: words, positions, colors, sizes.
- When a request is loose ("make it pop"), make one or two clear changes in the spirit of the design.
- <ff-device>, <ff-crop> and <ff-backdrop> stand for the device with the real screenshot, an enlarged part of it, and shared artwork. Keep them. To move or resize one, change its left, top, width or rotate attributes (pixels and degrees); to remove an <ff-crop>, leave it out. Never draw a device or app interface yourself.
- Keep every data-ff attribute on the elements that stay.
- Text has to stay readable, inside its box and inside the canvas.
- No scripts, no <style>, no <img>, no outside files. New elements use inline styles.
- Do not add ratings, prices, awards or claims unless the request spells them out.`;

export type EditInput = {
  request: string;
  /** Folded with foldScreen. */
  html: string;
  /** Set when one element is selected: only that element is returned. */
  element?: string | null;
  canvasWidth: number;
  canvasHeight: number;
};

export const editPrompt = ({ request, html, element, canvasWidth, canvasHeight }: EditInput): Prompt => ({
  system: `${EDIT_SYSTEM}\n\n${
    element
      ? "One element is selected. Answer with the new HTML of that element only, with the same data-ff-node-id on it, and nothing else."
      : "Answer with the complete HTML of the picture and nothing else."
  }`,
  user: [
    `The canvas is ${canvasWidth} x ${canvasHeight} px.`,
    `The picture:\n${html}`,
    ...(element ? [`The selected element:\n${element}`] : []),
    `The request:\n<request>\n${request.trim()}\n</request>`,
  ].join("\n\n"),
});

// ---------------------------------------------------------------------------
// 4. Translation
// ---------------------------------------------------------------------------

const TRANSLATE_SYSTEM = `You localize the words on app store screenshots. A native copywriter should not be able to tell that they were translated.

- Write what a native speaker would write for the same purpose. Keep the promise and the tone, not the sentence structure.
- Each entry has a space limit in characters. Stay within it; shorten the idea rather than squeeze the words.
- Numbered tags such as <1>word</1> mark styled words. Keep every tag, once, around the words that carry the same emphasis in your sentence. <2/> stands for a line break or a drawing: keep it where it makes sense.
- Keep the names of apps and brands. Use the terms Apple and Google use in that language for things like widgets, notifications or settings.
- Follow the capitalization, quotation marks and punctuation of the language. No full stop at the end of headlines. No emoji.
- Address the reader the way successful apps do in that market.

Answer with one JSON object that maps each number to its text, and nothing else.`;

export const translatePrompt = (units: TextUnit[], language: string, brief = ""): Prompt => {
  const locale = findLocale(language);
  return {
    system: TRANSLATE_SYSTEM,
    user: [
      `Language: ${language}${locale ? ` (${locale.native}, ${locale.tag})` : ""}`,
      ...(brief.trim() ? [`The app:\n<brief>\n${brief.trim().slice(0, 600)}\n</brief>`] : []),
      `The texts, in the order people see them:\n${JSON.stringify(
        Object.fromEntries(units.map((unit) => [unit.id, { kind: unit.kind, text: unit.text, limit: unit.budget }])),
        null,
        1
      )}`,
    ].join("\n\n"),
  };
};

/** Reads the answer to translatePrompt; entries that are missing or empty are left out. */
export const readTranslations = (value: unknown): Map<number, string> => {
  const result = new Map<number, string>();
  if (typeof value !== "object" || value === null) return result;
  for (const [key, entry] of Object.entries(value)) {
    const id = Number(key);
    const text = typeof entry === "string" ? entry : typeof entry === "object" && entry && "text" in entry ? (entry as { text: unknown }).text : null;
    if (Number.isInteger(id) && typeof text === "string" && text.trim()) result.set(id, text.trim());
  }
  return result;
};

/** Marks used by tests and callers to tell a finished screen from a draft. */
export const isFinishedScreen = (html: string): boolean => html.includes(`${DEVICE_FRAME_ATTR}=`);
