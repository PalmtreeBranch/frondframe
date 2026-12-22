import { existsSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import { FrondFrameError } from "../src/errors.ts";
import { Ai, type AiOptions } from "../src/providers.ts";
import { Studio } from "../src/studio.ts";

/** The package folder, also when the tests run from their compiled copy. */
export const ROOT = (() => {
  let folder = path.dirname(fileURLToPath(import.meta.url));
  while (!existsSync(path.join(folder, "package-lock.json"))) folder = path.dirname(folder);
  return folder;
})();

/** What Node needs to start the real program, compiled or not. */
export const PROGRAM = (() => {
  const extension = path.extname(fileURLToPath(import.meta.url));
  return [...(extension === ".ts" ? ["--experimental-strip-types"] : []), fileURLToPath(new URL(`../src/cli${extension}`, import.meta.url))];
})();

export const EXAMPLE = path.join(ROOT, "examples/plant-app");
export const SHOTS = path.join(EXAMPLE, "screenshots");
export const EXAMPLE_PLAN = JSON.parse(readFileSync(path.join(EXAMPLE, "frondframe.json"), "utf8")).plan as Record<string, unknown> & { screens: Array<Record<string, unknown>> };

export const tempFolder = async (t: TestContext): Promise<string> => {
  const folder = await mkdtemp(path.join(tmpdir(), "frondframe-"));
  t.after(() => rm(folder, { recursive: true, force: true }));
  return folder;
};

/** For assert.rejects: the code, and words that have to be in the message or the advice. */
export const failsWith = (code: string, words = /./) => (error: unknown): boolean =>
  error instanceof FrondFrameError && error.code === code && words.test(`${error.message} ${error.next}`);

let shared: Studio | undefined;
let browser: Promise<string | null> | undefined;

/** One browser for a whole test file. Without any browser these tests are skipped, except in CI. */
export const studioFor = async (t: TestContext): Promise<Studio | null> => {
  shared ??= new Studio();
  browser ??= shared.renderer.browser().then(
    () => null,
    (error: Error) => error.message
  );
  const problem = await browser;
  if (!problem) return shared;
  if (process.env.CI) throw new Error(problem);
  t.skip(problem);
  return null;
};

export const closeStudio = async (): Promise<void> => shared?.close();

/** A model that answers with what a test hands in, and the prompts it got. */
export const fakeModel = (answer: (prompt: { system: string; user: string; images: number }) => unknown) => {
  const prompts: Array<{ model: string; system: string; user: string; images: number }> = [];
  const reply = async (_: string, init: RequestInit): Promise<Response> => {
    const { model, messages } = JSON.parse(String(init.body));
    const [system, user] = messages as Array<{ content: string | Array<{ type: string; text?: string }> }>;
    const parts = typeof user!.content === "string" ? [{ type: "text", text: user!.content }] : user!.content;
    const prompt = { model, system: system!.content as string, user: parts.map((part) => part.text ?? "").join(""), images: parts.filter((part) => part.type !== "text").length };
    prompts.push(prompt);
    const content = answer(prompt);
    return Response.json({
      choices: [{ message: { content: typeof content === "string" ? content : JSON.stringify(content) }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1000, completion_tokens: 500, cost: 0.01 },
    });
  };
  const createAi = (options: Partial<AiOptions> = {}) => new Ai({ ...options, env: { AI_GATEWAY_API_KEY: "vck_topsecret" }, wait: async () => {}, fetch: reply as unknown as typeof fetch });
  return { prompts, createAi };
};
