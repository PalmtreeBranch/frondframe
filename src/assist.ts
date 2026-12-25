import { extractJson } from "./core/json.ts";
import { editPrompt, followRequest, planPrompt, readRevision, readTranslations, revisePrompt, translatePrompt } from "./core/prompts.ts";
import { findStoreSize } from "./core/sizes.ts";
import { VARIATIONS } from "./core/styles.ts";
import { FrondFrameError } from "./errors.ts";
import { languageName, readLanguage, type Project } from "./project.ts";
import type { Ai } from "./providers.ts";
import { planOf } from "./set.ts";
import type { Studio } from "./studio.ts";

/** The steps a model does for people who use their own key. An assistant that speaks MCP does the same steps itself. */

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** Asks once more when the answer can't be used. Models are rarely wrong twice in a row. */
const twice = async <T>(ask: () => Promise<T | null>): Promise<T | null> => (await ask()) ?? (await ask());

export type VariationName = { folder: string; name: string };
export const variationNames = (count: number): VariationName[] =>
  VARIATIONS.slice(0, count).map(({ name }, index) => ({ folder: `${index + 1}-${name.toLowerCase()}`, name }));

export const planWithModel = async (
  studio: Studio,
  project: Project,
  ai: Ai,
  { variation = 0, variationCount = 1, signal }: { variation?: number; variationCount?: number; signal?: AbortSignal } = {}
): Promise<string[]> => {
  const { data } = project;
  const size = findStoreSize(data.dimensions)!;
  const { system, user } = planPrompt({
    brief: data.brief,
    screenCount: data.screenshots.length,
    device: data.device,
    canvasWidth: size.width,
    canvasHeight: size.height,
    options: data.options,
    variation,
    variationCount,
    ...languageDirection(data.language),
  });
  const images = await studio.modelImages(project);
  const plan = await twice(async () => {
    const answer = await ai.ask({ task: "plan", system, user, images, signal });
    const value = extractJson(answer.text);
    const source = isRecord(value) && isRecord(value.plan) ? value.plan : value;
    return isRecord(source) && Array.isArray(source.screens) && source.screens.length > 0 ? source : null;
  });
  if (!plan) {
    throw new FrondFrameError("bad_answer", `${ai.modelFor("plan")} did not answer with a plan.`, "Choose a stronger model with --model or FRONDFRAME_MODEL. It has to see pictures and write JSON.");
  }
  return studio.setPlan(project, plan);
};

/** The words are saved and exported as this language, so the model must not choose another one. */
export const languageDirection = (language: string): { direction: string } => ({ direction: `Write every headline and second line in ${languageName(language)}.` });

const editScreen = async (studio: Studio, project: Project, ai: Ai, screen: number, request: string, signal?: AbortSignal, targetSize?: ReturnType<typeof findStoreSize>): Promise<void> => {
  const { html, size } = await studio.readScreen(project, screen, targetSize);
  const prompt = editPrompt({ request, html, canvasWidth: size.width, canvasHeight: size.height });
  let problem: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const answer = await ai.ask({ task: "edit", ...prompt, signal });
    if (answer.cutOff) problem = new FrondFrameError("bad_answer", `${ai.modelFor("edit")} stopped in the middle of its answer.`, "Try again, or choose another model.");
    else {
      try {
        return await studio.writeScreen(project, screen, answer.text, targetSize);
      } catch (error) {
        if (!(error instanceof FrondFrameError) || !["bad_html", "device_missing"].includes(error.code)) throw error;
        problem = new FrondFrameError("bad_answer", `${ai.modelFor("edit")} did not return a usable screen. ${error.message}`, "Say it in other words, or choose another model.");
      }
    }
  }
  throw problem;
};

export type EditResult = {
  /** What is different now, in the words of the model. Empty for a single screen. */
  reply: string;
  /** Screens that look different. Empty when nothing changed. */
  changed: number[];
  notes: string[];
};

/** Changes one screen when a number is given. Without one the request is about the whole set and goes through its plan. */
export const editWithModel = async (
  studio: Studio,
  project: Project,
  ai: Ai,
  request: string,
  { screen, size: targetSize, signal }: { screen?: number; size?: ReturnType<typeof findStoreSize>; signal?: AbortSignal } = {}
): Promise<EditResult> => {
  const { data } = project;
  if (!request.trim()) throw new FrondFrameError("no_request", "The request is empty.", "Say what should be different.");
  if (screen !== undefined) {
    await editScreen(studio, project, ai, screen, request, signal, targetSize);
    return { reply: "", changed: [screen], notes: [] };
  }

  const before = planOf(data);
  const size = findStoreSize(data.dimensions)!;
  const prompt = revisePrompt({ request, plan: before, brief: data.brief, options: data.options, device: data.device, canvasWidth: size.width, canvasHeight: size.height });
  const revision = await twice(async () => readRevision(extractJson((await ai.ask({ task: "edit", ...prompt, signal })).text), before.screens.length));
  if (!revision) throw new FrondFrameError("bad_answer", `${ai.modelFor("edit")} did not answer in the expected form.`, "Say it in other words, name one screen, or choose another model.");

  const byHand = new Set(data.edits.filter((edit) => edit.dimensions === data.dimensions).map((edit) => edit.screen));
  const notes = revision.changes ? (await studio.changePlan(project, { changes: revision.changes })).notes : [];
  const after = planOf(data);
  const follow = before.screens.map((_, index) => (byHand.has(index + 1) ? followRequest(request, before, after, index) : null));

  const jobs = before.screens.flatMap((_, index) => {
    const parts = [follow[index], ...revision.edits.filter((edit) => edit.index === index).map((edit) => edit.request)].filter((part): part is string => Boolean(part));
    return parts.length > 0 ? [{ screen: index + 1, request: parts.join("\n\n") }] : [];
  });
  // One after the other: every one of them saves the project.
  for (const job of jobs) await editScreen(studio, project, ai, job.screen, job.request, signal);

  const redrawn = JSON.stringify(before) === JSON.stringify(after) ? [] : before.screens.flatMap((_, index) => (byHand.has(index + 1) ? [] : [index + 1]));
  return {
    reply: revision.reply,
    changed: [...new Set([...redrawn, ...jobs.map((job) => job.screen)])].sort((one, other) => one - other),
    notes,
  };
};

export const translateWithModel = async (
  studio: Studio,
  project: Project,
  ai: Ai,
  language: string,
  { signal, screenshots }: { signal?: AbortSignal; screenshots?: Record<string, string> } = {}
): Promise<string[]> => {
  const name = readLanguage(language);
  const texts = await studio.texts(project);
  const units = texts.map(({ kind, text, limit }, index) => ({ id: index + 1, kind, text, budget: limit }));
  const found = new Map<number, string>();
  await twice(async () => {
    const open = units.filter((unit) => !found.has(unit.id));
    if (open.length === 0) return true;
    const { text } = await ai.ask({ task: "translate", ...translatePrompt(open, name, project.data.brief), signal });
    for (const [id, translation] of readTranslations(extractJson(text))) if (open.some((unit) => unit.id === id)) found.set(id, translation);
    return found.size === units.length || null;
  });
  if (found.size === 0 && units.length > 0) {
    throw new FrondFrameError("bad_answer", `${ai.modelFor("translate")} did not answer with translations.`, "Try again, or choose another model.");
  }
  return studio.translate(project, name, Object.fromEntries([...found].map(([id, translation]) => [texts[id - 1]!.id, translation])), screenshots);
};
