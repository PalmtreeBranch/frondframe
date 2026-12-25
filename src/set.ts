import { createHash } from "node:crypto";
import { composeScreen, layoutPlan } from "./core/compose.ts";
import { finishEdit, finishScreen } from "./core/finish.ts";
import { FONT_LIBRARY } from "./core/fonts.ts";
import { LAYOUT_IDS } from "./core/layout.ts";
import { applyOptions, findRiskyClaims, snapPlan, type SetPlan } from "./core/plan.ts";
import { findStoreSize, type StoreSize } from "./core/sizes.ts";
import type { Pixels } from "./core/snap.ts";
import { readTexts } from "./core/text.ts";
import { FrondFrameError } from "./errors.ts";
import type { Picture } from "./files.ts";
import type { ProjectData } from "./project.ts";

/** From a project to the HTML of every screen at one size and in one language. Nothing here touches the disk. */

/** A screenshot with what the layout wants to know about it. */
export type Material = { picture: Picture; pixels: Pixels; url: string; aspect: number };

export type BuiltScreen = {
  /** 1 is the first. */
  screen: number;
  html: string;
  canvasWidth: number;
  canvasHeight: number;
  /** From the canvas to the size that was asked for. */
  scale: number;
  byHand: boolean;
};

export type BuiltSet = { screens: BuiltScreen[]; warnings: string[] };

const list = (numbers: number[]): string =>
  numbers.length < 2 ? `Screen ${numbers[0]}` : `Screens ${numbers.slice(0, -1).join(", ")} and ${numbers[numbers.length - 1]}`;
const were = (numbers: number[]): string => (numbers.length < 2 ? "was" : "were");

/** Changes by hand carry over between sizes of the same device and nearly the same shape. */
export const sameShape = (one: StoreSize, other: StoreSize): boolean =>
  one.device === other.device && Math.abs(one.width / one.height / (other.width / other.height) - 1) < 0.02;

/** The size a change by hand is kept for. */
export const editSize = (data: ProjectData, size: StoreSize): StoreSize => {
  const design = findStoreSize(data.dimensions)!;
  return sameShape(design, size) ? design : size;
};

export const planOf = (data: ProjectData): SetPlan => {
  if (data.plan) return data.plan;
  throw new FrondFrameError("no_plan", "This set has no plan yet, so there is nothing to draw.", "Write the plan first: create_set as a tool, or frondframe generate on the command line.");
};

export const buildSet = (data: ProjectData, size: StoreSize, material: Material[]): BuiltSet => {
  const { device, options } = data;
  const { width, height } = size;
  const wanted = applyOptions(planOf(data), options);
  const plan = snapPlan(wanted, material.map((entry) => entry.pixels));
  const layouts = layoutPlan(plan, { canvasWidth: width, canvasHeight: height, device, imageAspects: material.map((entry) => entry.aspect), options });

  const warnings: string[] = [];
  const cut = wanted.screens.flatMap((screen, index) => (screen.layout === "lift" && plan.screens[index]!.layout !== "lift" ? [index + 1] : []));
  if (cut.length > 0) {
    warnings.push(
      `${list(cut)} ${were(cut)} meant to lift a part out of the screenshot, but the region cuts through something, so the whole device is shown. To lift it, point "focus" at one complete card or a group of whole rows.`
    );
  }

  const otherShape: number[] = [];
  const screens = plan.screens.map((_, index): BuiltScreen => {
    const { url: imageUrl, aspect: imageAspect } = material[index]!;
    const context = { device, canvasWidth: width, canvasHeight: height, imageUrl, imageAspect, options };
    const layout = layouts[index]!;
    const composed = finishScreen(composeScreen(plan, index, layout, options), { ...context, layout, plan, index });
    const own = { screen: index + 1, html: composed.html, canvasWidth: width, canvasHeight: height, scale: 1, byHand: false };

    const edits = data.edits.filter((edit) => edit.screen === index + 1);
    const edit = edits.find((entry) => entry.dimensions === editSize(data, size).dimensions);
    if (!edit) {
      if (edits.length > 0) otherShape.push(index + 1);
      return own;
    }
    const canvasWidth = findStoreSize(edit.dimensions)?.width ?? width;
    const scale = width / canvasWidth;
    const canvasHeight = Math.ceil(height / scale);
    const finished = finishEdit(edit.html, composed.html, { ...context, canvasWidth, canvasHeight });
    if (finished.fatal.length === 0) return { ...own, html: finished.html, canvasWidth, canvasHeight, scale, byHand: true };
    warnings.push(`The change by hand of screen ${index + 1} can't be read any more, so the screen is drawn from the plan.`);
    return own;
  });
  if (otherShape.length > 0) {
    warnings.push(`${list(otherShape)} ${were(otherShape)} changed by hand at another shape. At ${size.dimensions} the version from the plan is used.`);
  }
  return { screens, warnings };
};

/** One text of the set. The same words on several screens count once. */
export type SetText = { id: string; kind: "headline" | "text"; text: string; limit: number; screens: number[] };

const plain = (value: string): string => value.replace(/<\/?\d+\s*\/?>/g, "").replace(/\s+/g, " ").trim();
const tags = (value: string): string => [...value.matchAll(/<\d+\s*\/?>/g)].map((match) => match[0]).sort().join("");

/** The id holds a trace of the text, so an old list of texts can't land on a changed set. */
const textId = (text: string, position: number): string => `${position}-${createHash("sha256").update(text).digest("hex").slice(0, 4)}`;

export const textsOf = (screens: BuiltScreen[]): SetText[] => {
  const found = new Map<string, Omit<SetText, "id">>();
  for (const { screen, html } of screens) {
    for (const { kind, text, budget } of readTexts(html).units) {
      const known = found.get(text);
      if (!known) found.set(text, { kind, text, limit: budget, screens: [screen] });
      else {
        known.limit = Math.min(known.limit, budget);
        if (!known.screens.includes(screen)) known.screens.push(screen);
      }
    }
  }
  return [...found.values()].map((entry, index) => ({ id: textId(entry.text, index + 1), ...entry }));
};

export const plainText = (value: string): string => plain(value);

/** Checks whether a source text has a translation stored by exact key or tag-stripped plain text. */
export const hasTranslation = (translations: Record<string, string>, source: string): boolean => {
  if (translations[source]?.trim()) return true;
  const target = plain(source);
  return Object.entries(translations).some(([key, value]) => Boolean(value.trim()) && plain(key) === target);
};

/** Puts a translation in. What has no translation yet stays in the original language and is reported. */
export const translateSet = (screens: BuiltScreen[], language: string, translations: Record<string, string>): BuiltSet => {
  const loose = new Map(Object.entries(translations).map(([source, target]) => [plain(source), target]));
  const missing = new Set<string>();
  const translated = screens.map((screen) => {
    const document = readTexts(screen.html);
    const targets = document.units.flatMap(({ id, text }): Array<[number, string]> => {
      const target = translations[text] ?? loose.get(plain(text));
      if (target) return [[id, target]];
      missing.add(plain(text));
      return [];
    });
    return { ...screen, html: document.apply(new Map(targets)) };
  });
  return {
    screens: translated,
    warnings: missing.size === 0 ? [] : [`Not translated into ${language} yet: ${[...missing].map((text) => `"${text}"`).join(", ")}.`],
  };
};

/** What a translation lost or where it is long, so that its author can improve it. */
export const translationNotes = (text: SetText, target: string): string[] => {
  const length = [...plain(target)].length;
  return [
    ...(tags(text.text) === tags(target) ? [] : [`"${plain(target)}" does not have the same numbered tags as the original, so its styling is lost. The original is: ${text.text}`]),
    ...(length > text.limit ? [`"${plain(target)}" is ${length} characters long, the limit is ${text.limit}.`] : []),
  ];
};

/** Wording that the stores often reject and that the brief does not back up. */
export const claimNotes = (screens: BuiltScreen[], brief: string): string[] => {
  const claims = findRiskyClaims(screens.flatMap((screen) => readTexts(screen.html).units.map((unit) => plain(unit.text))).join("\n"), brief);
  return claims.length === 0
    ? []
    : [`The words may contain claims that the stores reject or that the brief does not mention (${claims.join(", ")}). Check that they are true, or change them.`];
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Says what a plan lost on the way in, so that its author can correct it instead of wondering. */
export const planNotes = (input: unknown, plan: SetPlan): string[] => {
  const source = isRecord(input) ? (isRecord(input.plan) ? input.plan : input) : {};
  const notes: string[] = [];
  const count = plan.screens.length;
  const screens: unknown[] = Array.isArray(source.screens) ? source.screens : [];
  if (screens.length !== count) notes.push(`The plan describes ${screens.length} screens, the set has ${count} screenshots. There has to be one entry per screenshot, in the same order.`);

  const fonts = isRecord(source.fonts) ? source.fonts : {};
  for (const role of ["display", "text"] as const) {
    const wanted = fonts[role];
    if (typeof wanted !== "string" || !wanted.trim() || wanted.trim().toLowerCase() === plan.fonts[role].toLowerCase()) continue;
    const known = FONT_LIBRARY.some((font) => font.family.toLowerCase() === wanted.trim().toLowerCase());
    notes.push(`${wanted} is ${known ? "too decorative for small text" : "not in the font library"}, so ${plan.fonts[role]} is used.`);
  }
  for (const [name, value] of Object.entries(isRecord(source.palette) ? source.palette : {})) {
    if (typeof value === "string" && !/^#?(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(value.trim())) notes.push(`The color ${name} is "${value.slice(0, 40)}". Write colors as #rrggbb.`);
  }
  plan.screens.forEach((screen, index) => {
    const raw = screens[index];
    if (!isRecord(raw)) return;
    const said = (key: string) => (typeof raw[key] === "string" ? (raw[key] as string).trim() : "");
    const name = `Screen ${index + 1}`;
    if (!screen.headline) notes.push(`${name} has no headline.`);
    if ([...said("headline")].length > 64) notes.push(`The headline of ${name.toLowerCase()} was cut to "${screen.headline}". Keep it under 64 characters, better under 32.`);
    if ([...said("subheadline")].length > 96) notes.push(`The second line of ${name.toLowerCase()} was cut to "${screen.subheadline}". Keep it under 96 characters.`);
    if (said("emphasis") && !screen.emphasis) notes.push(`The emphasis "${said("emphasis").slice(0, 60)}" does not stand in the headline of ${name.toLowerCase()} word for word, so nothing is highlighted.`);
    if (said("layout") && !(LAYOUT_IDS as string[]).includes(said("layout"))) notes.push(`${name} asks for the layout "${said("layout").slice(0, 40)}". There are: ${LAYOUT_IDS.join(", ")}.`);
    if (said("layout") === "lift" && !screen.focus) notes.push(`${name} has the layout "lift" but no usable "focus" region, so it is drawn as "hero".`);
  });
  return notes;
};
