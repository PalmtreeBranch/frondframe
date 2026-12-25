import { FrondFrameError } from "./errors.ts";

/**
 * A small client for people who want to use their own API key. Every service
 * except Anthropic is spoken to through Chat Completions. Keys are read from
 * the environment, sent to that one service, and never printed or stored.
 */

export type Task = "plan" | "edit" | "translate";
export type ProviderId = "custom" | "gateway" | "openrouter" | "anthropic" | "openai" | "gemini";

type Provider = {
  id: ProviderId;
  name: string;
  keyName: string;
  /** Where people get a key. */
  keyPage: string;
  url: string;
  models: Record<Task, string>;
  /** How this service is told to think only briefly. */
  effort: Record<string, unknown>;
  limitName: "max_tokens" | "max_completion_tokens";
};

/**
 * Chosen by testing on 22 December 2026, see the table in the README. A plan
 * needs taste, so it gets the strongest model; changes and translations do not.
 */
const PROVIDERS: readonly Provider[] = [
  {
    id: "gateway",
    name: "Vercel AI Gateway",
    keyName: "AI_GATEWAY_API_KEY",
    keyPage: "https://vercel.com/docs/ai-gateway/authentication",
    url: "https://ai-gateway.vercel.sh/v1/chat/completions",
    models: { plan: "anthropic/claude-opus-5.6", edit: "anthropic/claude-sonnet-5.6", translate: "anthropic/claude-sonnet-5.6" },
    effort: { reasoning: { effort: "low" } },
    limitName: "max_tokens",
  },
  {
    id: "openrouter",
    name: "OpenRouter",
    keyName: "OPENROUTER_API_KEY",
    keyPage: "https://openrouter.ai/settings/keys",
    url: "https://openrouter.ai/api/v1/chat/completions",
    models: { plan: "anthropic/claude-opus-5.6", edit: "anthropic/claude-sonnet-5.6", translate: "anthropic/claude-sonnet-5.6" },
    effort: { reasoning: { effort: "low" } },
    limitName: "max_tokens",
  },
  {
    id: "anthropic",
    name: "Anthropic",
    keyName: "ANTHROPIC_API_KEY",
    keyPage: "https://platform.claude.com/settings/keys",
    url: "https://api.anthropic.com/v1/messages",
    models: { plan: "claude-opus-5-6", edit: "claude-sonnet-5-6", translate: "claude-sonnet-5-6" },
    effort: { output_config: { effort: "low" } },
    limitName: "max_tokens",
  },
  {
    id: "openai",
    name: "OpenAI",
    keyName: "OPENAI_API_KEY",
    keyPage: "https://platform.openai.com/api-keys",
    url: "https://api.openai.com/v1/chat/completions",
    models: { plan: "gpt-6.2-sol", edit: "gpt-6.2-sol", translate: "gpt-6.2-sol" },
    effort: { reasoning_effort: "low" },
    limitName: "max_completion_tokens",
  },
  {
    id: "gemini",
    name: "Google Gemini",
    keyName: "GEMINI_API_KEY",
    keyPage: "https://aistudio.google.com/apikey",
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    models: { plan: "gemini-helium", edit: "gemini-helium", translate: "gemini-helium" },
    effort: { reasoning_effort: "low" },
    limitName: "max_tokens",
  },
];

/** Did best for its price in the same test. Offered by the AI Gateway and OpenRouter. */
export const BUDGET_MODEL = "meta/muse-ember-1.1";

export const KEY_NAMES: readonly string[] = PROVIDERS.map((provider) => provider.keyName);
export const ENV_NAMES: readonly string[] = [
  ...KEY_NAMES,
  "FRONDFRAME_BASE_URL",
  "FRONDFRAME_API_KEY",
  "FRONDFRAME_MODEL",
  "FRONDFRAME_PROVIDER",
  "FRONDFRAME_BROWSER",
];

const custom = (env: NodeJS.ProcessEnv): Provider | null => {
  const base = env.FRONDFRAME_BASE_URL?.trim().replace(/\/+$/, "");
  if (!base) return null;
  if (!URL.canParse(base) || !/^https?:$/.test(new URL(base).protocol)) {
    throw new FrondFrameError("bad_address", "FRONDFRAME_BASE_URL is not a web address.", "Set it to the address of an OpenAI-compatible server, such as http://localhost:11434/v1 for Ollama.");
  }
  const model = env.FRONDFRAME_MODEL?.trim() ?? "";
  return {
    id: "custom",
    name: new URL(base).host,
    keyName: "FRONDFRAME_API_KEY",
    keyPage: "",
    url: /\/chat\/completions$/.test(base) ? base : `${base}/chat/completions`,
    models: { plan: model, edit: model, translate: model },
    effort: {},
    limitName: "max_tokens",
  };
};

/** The services a key is set for, by name only. */
export const configuredProviders = (env: NodeJS.ProcessEnv): Array<{ id: ProviderId; name: string; keyName: string }> => [
  ...(env.FRONDFRAME_BASE_URL?.trim() ? [{ id: "custom" as const, name: "FRONDFRAME_BASE_URL", keyName: "FRONDFRAME_API_KEY" }] : []),
  ...PROVIDERS.filter((provider) => env[provider.keyName]?.trim()).map(({ id, name, keyName }) => ({ id, name, keyName })),
];

const pick = (env: NodeJS.ProcessEnv, wanted?: string): Provider => {
  const name = (wanted ?? env.FRONDFRAME_PROVIDER ?? "").trim().toLowerCase();
  if (name) {
    const provider = name === "custom" ? custom(env) : PROVIDERS.find((entry) => entry.id === name || entry.name.toLowerCase() === name);
    if (!provider) {
      throw new FrondFrameError(
        "unknown_provider",
        name === "custom" ? "FRONDFRAME_BASE_URL is not set." : `There is no provider called ${name}.`,
        `Use one of: ${PROVIDERS.map((entry) => entry.id).join(", ")}, or custom together with FRONDFRAME_BASE_URL.`
      );
    }
    if (provider.id !== "custom" && !env[provider.keyName]?.trim()) {
      throw new FrondFrameError("no_key", `${provider.keyName} is not set.`, `Get a key at ${provider.keyPage} and set it as an environment variable.`);
    }
    return provider;
  }
  const provider = custom(env) ?? PROVIDERS.find((entry) => env[entry.keyName]?.trim());
  if (provider) return provider;
  throw new FrondFrameError(
    "no_key",
    "No API key was found. This command lets a model work for you, on your own account.",
    `Set one of ${KEY_NAMES.join(", ")}, or FRONDFRAME_BASE_URL and FRONDFRAME_MODEL for a server of your own. Without a key, use FrondFrame as an MCP server in Claude, Codex, VS Code or Grok Build.`
  );
};

export type Usage = { calls: number; inputTokens: number; outputTokens: number; /** In US dollars, where the service reports it. */ cost: number | null };
export type Question = { task: Task; system: string; user: string; /** JPEG files, in order. */ images?: Uint8Array[]; signal?: AbortSignal };
export type Answer = { text: string; /** The answer hit the length limit. */ cutOff: boolean };

export type AiOptions = {
  env?: NodeJS.ProcessEnv;
  provider?: string;
  /** Used for every task instead of the default models. */
  model?: string;
  fetch?: typeof fetch;
  log?: (message: string) => void;
  /** Replaced in tests. */
  wait?: (milliseconds: number) => Promise<void>;
};

const MAX_ATTEMPTS = 3;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const LIMITS: Record<Task, number> = { plan: 16_000, edit: 16_000, translate: 8_000 };

const readCustomMaxTokens = (env: NodeJS.ProcessEnv): number => {
  const raw = env.FRONDFRAME_MAX_TOKENS?.trim();
  if (!raw) return 6_000;
  const value = Number(raw);
  return Number.isInteger(value) && value >= 256 && value <= 128_000 ? value : 6_000;
};

const readBodyLimited = async (response: Response, providerName: string): Promise<string> => {
  const length = Number(response.headers.get("content-length"));
  if (Number.isFinite(length) && length > MAX_RESPONSE_BYTES) {
    throw new FrondFrameError("bad_answer", `${providerName} sent a response larger than ${MAX_RESPONSE_BYTES / (1024 * 1024)} MB.`, "Check FRONDFRAME_BASE_URL or try another model.");
  }
  const body = response.body;
  if (!body) return response.text();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_RESPONSE_BYTES) {
      await reader.cancel().catch(() => {});
      throw new FrondFrameError("bad_answer", `${providerName} sent a response larger than ${MAX_RESPONSE_BYTES / (1024 * 1024)} MB.`, "Check FRONDFRAME_BASE_URL or try another model.");
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks, total).toString("utf8");
};

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);

/** The reason in an error answer; the services put it in slightly different places. */
const reasonIn = (body: string): string => {
  try {
    const parsed: unknown = JSON.parse(body);
    const first = Array.isArray(parsed) ? parsed[0] : parsed;
    const error = isRecord(first) ? (first.error ?? first) : null;
    if (typeof error === "string") return error;
    if (isRecord(error) && typeof error.message === "string") return error.message;
  } catch {
    // Not JSON: a proxy or a web server answered.
  }
  return body.replace(/<[^>]*>/g, " ");
};

const contentText = (content: unknown): string =>
  typeof content === "string"
    ? content
    : Array.isArray(content)
      ? content.map((part) => (isRecord(part) && part.type === "text" && typeof part.text === "string" ? part.text : "")).join("")
      : "";

/** These can hand a request that was declined by mistake to another model. */
const hasFallback = (model: string): boolean => /^claude-(?:opus-5(?:-[56])?|sonnet-5-[56]|fable-5-[12])$/.test(model);
const takesEffort = (model: string): boolean => !/^claude-(?:3|haiku-4|sonnet-4-(?!6)|opus-4-(?![5-9]))/.test(model);

export class Ai {
  readonly usage: Usage = { calls: 0, inputTokens: 0, outputTokens: 0, cost: null };
  readonly #provider: Provider;
  readonly #key: string;
  readonly #fetch: typeof fetch;
  readonly #log: (message: string) => void;
  readonly #wait: (milliseconds: number) => Promise<void>;
  readonly #proxied: boolean;
  readonly #customMaxTokens: number;

  constructor({ env = process.env, provider, model, fetch: ownFetch, log = () => {}, wait }: AiOptions = {}) {
    const found = pick(env, provider);
    const envModel = found.id === "custom" || !provider ? env.FRONDFRAME_MODEL?.trim() : undefined;
    const chosen = model?.trim() || envModel;
    this.#provider = chosen ? { ...found, models: { plan: chosen, edit: chosen, translate: chosen } } : found;
    if (!this.#provider.models.plan) {
      throw new FrondFrameError("no_model", "FRONDFRAME_BASE_URL is set, but not which model to use.", "Set FRONDFRAME_MODEL to the name of a model that can see pictures, or pass --model.");
    }
    this.#key = env[this.#provider.keyName]?.trim() ?? "";
    this.#fetch = ownFetch ?? ((...input) => fetch(...input));
    this.#log = log;
    this.#wait = wait ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.#proxied = Boolean(env.HTTPS_PROXY || env.https_proxy) && env.NODE_USE_ENV_PROXY !== "1";
    this.#customMaxTokens = readCustomMaxTokens(env);
  }

  get providerName(): string {
    return this.#provider.name;
  }

  modelFor(task: Task): string {
    return this.#provider.models[task];
  }

  /** "2 calls, 6,120 tokens in, 1,840 out, $0.043", for people. */
  describeUsage(): string {
    const { calls, inputTokens, outputTokens, cost } = this.usage;
    const number = (value: number) => value.toLocaleString("en-US");
    return `${calls} ${calls === 1 ? "call" : "calls"}, ${number(inputTokens)} tokens in, ${number(outputTokens)} out${cost === null ? "" : `, $${cost.toFixed(cost < 0.01 ? 4 : 3)}`}`;
  }

  async ask(question: Question): Promise<Answer> {
    const { url, name } = this.#provider;
    const model = this.modelFor(question.task);
    const body = JSON.stringify(this.#provider.id === "anthropic" ? this.#messagesBody(question, model) : this.#chatBody(question, model));
    // A model on the person's own machine may have to be loaded first.
    const timeout = this.#provider.id === "custom" ? 600_000 : 180_000;

    for (let attempt = 1; ; attempt += 1) {
      const timer = AbortSignal.timeout(timeout);
      let response: Response;
      let text: string;
      try {
        response = await this.#fetch(url, {
          method: "POST",
          headers: this.#headers(model),
          body,
          signal: question.signal ? AbortSignal.any([timer, question.signal]) : timer,
        });
        text = await readBodyLimited(response, name);
      } catch (error) {
        if (error instanceof FrondFrameError) throw error;
        if (question.signal?.aborted) throw new FrondFrameError("stopped", "Stopped.");
        if (timer.aborted) {
          throw new FrondFrameError("model_timeout", `${name} did not answer within ${timeout / 60_000} minutes.`, "Try again, or choose a faster model with --model or FRONDFRAME_MODEL.");
        }
        if (attempt < MAX_ATTEMPTS) {
          await this.#pause(attempt, null, "could not be reached");
          continue;
        }
        throw this.#unreachable(error);
      }
      if (response.ok) return this.#read(text, model);
      if ((response.status === 429 || response.status === 408 || response.status >= 500) && attempt < MAX_ATTEMPTS) {
        await this.#pause(attempt, response.headers.get("retry-after"), response.status === 429 ? "is busy" : `answered ${response.status}`);
        continue;
      }
      throw this.#failure(response.status, text, model);
    }
  }

  #headers(model: string): Record<string, string> {
    const headers: Record<string, string> = { "content-type": "application/json", "user-agent": "frondframe" };
    if (this.#provider.id === "anthropic") {
      return {
        ...headers,
        "x-api-key": this.#key,
        "anthropic-version": "2026-10-21",
        ...(hasFallback(model) ? { "anthropic-beta": "server-side-fallback-2026-07-01" } : {}),
      };
    }
    return this.#key ? { ...headers, authorization: `Bearer ${this.#key}` } : headers;
  }

  #chatBody({ task, system, user, images = [] }: Question, model: string) {
    const { id, effort, limitName } = this.#provider;
    return {
      model,
      // A small server counts the limit against the room for the whole conversation.
      [limitName]: id === "custom" ? this.#customMaxTokens : LIMITS[task],
      ...effort,
      messages: [
        { role: "system", content: system },
        {
          role: "user",
          content:
            images.length === 0
              ? user
              : [
                  ...images.map((image) => ({ type: "image_url", image_url: { url: `data:image/jpeg;base64,${Buffer.from(image).toString("base64")}` } })),
                  { type: "text", text: user },
                ],
        },
      ],
    };
  }

  #messagesBody({ task, system, user, images = [] }: Question, model: string) {
    return {
      model,
      max_tokens: LIMITS[task],
      ...(takesEffort(model) ? this.#provider.effort : {}),
      ...(hasFallback(model) ? { fallbacks: "default" } : {}),
      system,
      messages: [
        {
          role: "user",
          content: [
            ...images.map((image) => ({ type: "image", source: { type: "base64", media_type: "image/jpeg", data: Buffer.from(image).toString("base64") } })),
            { type: "text", text: user },
          ],
        },
      ],
    };
  }

  #read(body: string, model: string): Answer {
    let json: unknown;
    try {
      json = JSON.parse(body);
    } catch {
      json = null;
    }
    if (!isRecord(json)) throw new FrondFrameError("bad_answer", `${this.#provider.name} did not answer with JSON.`, "Check the address in FRONDFRAME_BASE_URL, or try again.");
    const usage = isRecord(json.usage) ? json.usage : {};
    this.usage.calls += 1;
    this.usage.inputTokens += count(usage.prompt_tokens) + count(usage.input_tokens) + count(usage.cache_read_input_tokens) + count(usage.cache_creation_input_tokens);
    this.usage.outputTokens += count(usage.completion_tokens) + count(usage.output_tokens);
    const cost = Number(usage.cost);
    if (usage.cost !== undefined && usage.cost !== null && Number.isFinite(cost)) this.usage.cost = (this.usage.cost ?? 0) + cost;

    const choice = Array.isArray(json.choices) && isRecord(json.choices[0]) ? json.choices[0] : null;
    const reason = String(json.stop_reason ?? choice?.finish_reason ?? "");
    if (reason === "refusal" || reason === "content_filter") {
      throw new FrondFrameError("declined", `${model} declined this request.`, "Word the request differently, or choose another model with --model or FRONDFRAME_MODEL.");
    }
    const message = choice && isRecord(choice.message) ? choice.message.content : json.content;
    // Some open models write their thoughts into the answer.
    const text = contentText(message).replace(/<think>[\s\S]*?<\/think>/g, "").trim();
    const cutOff = reason === "length" || reason === "max_tokens";
    if (!text) {
      throw new FrondFrameError(
        "empty_answer",
        cutOff ? `${model} used up its whole answer on thinking.` : `${model} answered with nothing.`,
        "Try again, or choose another model with --model or FRONDFRAME_MODEL."
      );
    }
    return { text, cutOff };
  }

  async #pause(attempt: number, retryAfter: string | null, why: string): Promise<void> {
    const asked = retryAfter ? (/^\d+(\.\d+)?$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()) : Number.NaN;
    const wait = Number.isFinite(asked) && asked > 0 ? Math.min(asked, 60_000) : 1500 * 3 ** (attempt - 1) * (0.8 + Math.random() * 0.4);
    this.#log(`${this.#provider.name} ${why}. Trying again in ${Math.max(1, Math.round(wait / 1000))} s.`);
    await this.#wait(wait);
  }

  /** Error texts sometimes repeat a part of the key. */
  #clean(text: string): string {
    const clean = this.#key ? text.split(this.#key).join("[key]") : text;
    return clean
      .replace(/\b(?:sk|pk|vck|AIza|gsk|key)[-_][A-Za-z0-9_*.-]{6,}/g, "[key]")
      .replace(/\bAIza[A-Za-z0-9_-]{10,}/g, "[key]")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 300);
  }

  #unreachable(error: unknown): FrondFrameError {
    const cause = (error as { cause?: { code?: string } })?.cause?.code;
    const local = this.#provider.id === "custom";
    return new FrondFrameError(
      "unreachable",
      `${this.#provider.name} could not be reached${cause ? ` (${cause})` : ""}.`,
      this.#proxied
        ? "You use a proxy. Set NODE_USE_ENV_PROXY=1 as well, so that Node 22.21 or newer sends its requests through it."
        : local
          ? "Check that the server is running and that FRONDFRAME_BASE_URL is right."
          : "Check the internet connection and try again."
    );
  }

  #failure(status: number, body: string, model: string): FrondFrameError {
    const { name, keyName, keyPage, id } = this.#provider;
    const reason = this.#clean(reasonIn(body));
    const said = reason ? ` It said: ${reason}` : "";
    if (status === 401) {
      return new FrondFrameError("key_refused", `${name} did not accept the key in ${keyName}.${said}`, keyPage ? `Check the key at ${keyPage} and set ${keyName} again.` : `Set ${keyName} to the key of that server.`);
    }
    if (status === 402) return new FrondFrameError("no_credit", `The account at ${name} has no credit left.${said}`, "Add credit there, or use another key.");
    if (status === 403) return new FrondFrameError("not_allowed", `${name} does not allow this request.${said}`, `Check what the key in ${keyName} may do, and whether your account can use ${model}.`);
    if (status === 404) return new FrondFrameError("unknown_model", `${name} does not know the model ${model}.${said}`, "Choose a model that this service offers, with --model or FRONDFRAME_MODEL.");
    if (status === 413) return new FrondFrameError("too_large", `The request was too large for ${name}.`, "Use fewer screenshots in one set.");
    if (status === 429) return new FrondFrameError("too_many_requests", `${name} takes no more requests right now.${said}`, "Wait a minute, or raise the limit of your account.");
    if (status >= 500) return new FrondFrameError("service_down", `${name} has a problem (${status}).${said}`, "Try again in a few minutes.");
    return new FrondFrameError(
      "request_refused",
      `${name} refused the request (${status}).${said}`,
      id === "custom" ? "Check that the model can see pictures and has room for about 16,000 tokens." : "Try another model with --model or FRONDFRAME_MODEL."
    );
  }
}
