import assert from "node:assert/strict";
import { test } from "node:test";
import { Ai, configuredProviders, type AiOptions } from "../src/providers.ts";
import { failsWith } from "./support.ts";

type Call = { url: string; headers: Record<string, string>; body: Record<string, any> };
type Reply = { status?: number; body: unknown; headers?: Record<string, string> } | Error;

/** Answers with the replies in order and remembers what it was asked. */
const setup = (env: Record<string, string>, replies: Reply[], options: Partial<AiOptions> = {}) => {
  const calls: Call[] = [];
  const waits: number[] = [];
  const log: string[] = [];
  const ai = new Ai({
    env,
    log: (line) => void log.push(line),
    wait: async (milliseconds) => void waits.push(milliseconds),
    fetch: (async (url: string, init: RequestInit) => {
      calls.push({ url: String(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      const reply = replies[Math.min(calls.length, replies.length) - 1]!;
      if (reply instanceof Error) throw reply;
      return new Response(typeof reply.body === "string" ? reply.body : JSON.stringify(reply.body), { status: reply.status ?? 200, headers: reply.headers });
    }) as unknown as typeof fetch,
    ...options,
  });
  return { ai, calls, waits, log };
};

const chat = (content: string, usage: object = {}, reason = "stop"): Reply => ({ body: { choices: [{ message: { content }, finish_reason: reason }], usage } });
const QUESTION = { task: "plan", system: "Be brief.", user: "Hello", images: [new Uint8Array([1, 2, 3])] } as const;
const question = { ...QUESTION, images: [...QUESTION.images] };

test("the AI Gateway gets the tested models, low effort and the pictures", async () => {
  const { ai, calls } = setup({ AI_GATEWAY_API_KEY: "vck_secret" }, [chat("{}", { prompt_tokens: 100, completion_tokens: 20, cost: "0.0125" })]);
  assert.deepEqual(await ai.ask(question), { text: "{}", cutOff: false });
  const { url, headers, body } = calls[0]!;
  assert.equal(url, "https://ai-gateway.vercel.sh/v1/chat/completions");
  assert.equal(headers.authorization, "Bearer vck_secret");
  assert.equal(body.model, "anthropic/claude-opus-5.6");
  assert.deepEqual(body.reasoning, { effort: "low" });
  assert.equal(body.temperature, undefined);
  assert.deepEqual(body.messages[0], { role: "system", content: "Be brief." });
  assert.deepEqual(body.messages[1].content, [
    { type: "image_url", image_url: { url: "data:image/jpeg;base64,AQID" } },
    { type: "text", text: "Hello" },
  ]);
  assert.equal(ai.modelFor("edit"), "anthropic/claude-sonnet-5.6");
  await ai.ask({ ...question, images: [] });
  assert.equal(calls[1]!.body.messages[1].content, "Hello");
  assert.deepEqual(ai.usage, { calls: 2, inputTokens: 200, outputTokens: 40, cost: 0.025 });
  assert.equal(ai.describeUsage(), "2 calls, 200 tokens in, 40 out, $0.025");
});

test("Anthropic is spoken to in its own format", async () => {
  const usage = { input_tokens: 10, cache_read_input_tokens: 5, output_tokens: 7 };
  const { ai, calls } = setup({ ANTHROPIC_API_KEY: "sk-ant-secret" }, [
    { body: { content: [{ type: "thinking", thinking: "" }, { type: "text", text: "Hi" }], stop_reason: "end_turn", usage } },
  ]);
  assert.equal((await ai.ask(question)).text, "Hi");
  const { url, headers, body } = calls[0]!;
  assert.equal(url, "https://api.anthropic.com/v1/messages");
  assert.equal(headers["x-api-key"], "sk-ant-secret");
  assert.equal(headers.authorization, undefined);
  assert.match(headers["anthropic-version"]!, /^\d{4}-\d\d-\d\d$/);
  assert.equal(body.model, "claude-opus-5-6");
  assert.deepEqual(body.output_config, { effort: "low" });
  assert.equal(body.fallbacks, "default");
  assert.ok(headers["anthropic-beta"]);
  assert.equal(body.system, "Be brief.");
  assert.deepEqual(body.messages[0].content[0], { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AQID" } });
  // No price in the answer, so none is made up.
  assert.equal(ai.describeUsage(), "1 call, 15 tokens in, 7 out");
  const haiku = setup({ ANTHROPIC_API_KEY: "x" }, [{ body: { content: [{ type: "text", text: "Hi" }], stop_reason: "end_turn" } }], { model: "claude-haiku-5-5" });
  await haiku.ai.ask(question);
  assert.equal(haiku.calls[0]!.body.fallbacks, undefined);
  assert.equal(haiku.calls[0]!.headers["anthropic-beta"], undefined);
});

test("OpenAI and Gemini get their own names for the same things", async () => {
  const openai = setup({ OPENAI_API_KEY: "sk-x" }, [chat("ok")]);
  await openai.ai.ask(question);
  assert.equal(openai.calls[0]!.body.model, "gpt-6.2-sol");
  assert.equal(openai.calls[0]!.body.reasoning_effort, "low");
  assert.ok(openai.calls[0]!.body.max_completion_tokens > 0);
  assert.equal(openai.calls[0]!.body.max_tokens, undefined);
  const gemini = setup({ GEMINI_API_KEY: "AIzaX" }, [chat("ok")]);
  await gemini.ai.ask(question);
  assert.match(gemini.calls[0]!.url, /^https:\/\/generativelanguage\.googleapis\.com\/.+\/chat\/completions$/);
  assert.equal(gemini.calls[0]!.body.model, "gemini-helium");
});

test("a server of one's own needs a model, but no key", async () => {
  assert.throws(() => new Ai({ env: { FRONDFRAME_BASE_URL: "http://localhost:11434/v1" } }), failsWith("no_model", /FRONDFRAME_MODEL/));
  assert.throws(() => new Ai({ env: { FRONDFRAME_BASE_URL: "localhost" } }), failsWith("bad_address"));
  const { ai, calls } = setup({ FRONDFRAME_BASE_URL: "http://localhost:11434/v1/", FRONDFRAME_MODEL: "gemma" }, [chat("<think>hm</think> ok")]);
  assert.equal((await ai.ask(question)).text, "ok");
  assert.equal(calls[0]!.url, "http://localhost:11434/v1/chat/completions");
  assert.equal(calls[0]!.headers.authorization, undefined);
  assert.equal(calls[0]!.body.reasoning, undefined);
  assert.equal(calls[0]!.body.reasoning_effort, undefined);
});

test("which service is used can be read and forced", () => {
  const env = { OPENAI_API_KEY: "a", OPENROUTER_API_KEY: "b" };
  assert.equal(new Ai({ env }).providerName, "OpenRouter");
  assert.equal(new Ai({ env, provider: "openai" }).providerName, "OpenAI");
  assert.equal(new Ai({ env: { ...env, FRONDFRAME_PROVIDER: "openai" } }).providerName, "OpenAI");
  assert.equal(new Ai({ env, model: "meta/muse-ember-1.1" }).modelFor("translate"), "meta/muse-ember-1.1");
  // Explicit --provider should use that provider's default model rather than a leftover FRONDFRAME_MODEL.
  assert.equal(new Ai({ env: { ...env, FRONDFRAME_MODEL: "gemma" }, provider: "openai" }).modelFor("plan"), "gpt-6.2-sol");
  assert.deepEqual(configuredProviders(env).map(({ keyName }) => keyName), ["OPENROUTER_API_KEY", "OPENAI_API_KEY"]);
  assert.throws(() => new Ai({ env, provider: "gemini" }), failsWith("no_key", /GEMINI_API_KEY/));
  assert.throws(() => new Ai({ env, provider: "nope" }), failsWith("unknown_provider", /gateway/));
  assert.throws(() => new Ai({ env: {} }), failsWith("no_key", /ANTHROPIC_API_KEY.*MCP server/));
});

test("custom server supports configurable max tokens and rejects oversized responses", async () => {
  const custom = setup({ FRONDFRAME_BASE_URL: "http://localhost:11434/v1", FRONDFRAME_MODEL: "gemma", FRONDFRAME_MAX_TOKENS: "12000" }, [chat("ok")]);
  await custom.ai.ask(question);
  assert.equal(custom.calls[0]!.body.max_tokens, 12_000);

  const huge = setup({ OPENAI_API_KEY: "x" }, [{ status: 200, body: "x", headers: { "content-length": String(9 * 1024 * 1024) } }]);
  await assert.rejects(huge.ai.ask(question), failsWith("bad_answer", /larger than 8 MB/));
});

test("a busy service is asked again, a wrong key is not", async () => {
  const busy = setup({ OPENAI_API_KEY: "x" }, [{ status: 429, body: {}, headers: { "retry-after": "7" } }, { status: 503, body: "<html>down</html>" }, chat("ok")]);
  assert.equal((await busy.ai.ask(question)).text, "ok");
  assert.equal(busy.calls.length, 3);
  assert.equal(busy.waits[0], 7000);
  assert.match(busy.log[0]!, /OpenAI is busy\. Trying again in 7 s/);

  const down = setup({ OPENAI_API_KEY: "x" }, [{ status: 500, body: {} }]);
  await assert.rejects(down.ai.ask(question), failsWith("service_down"));
  assert.equal(down.calls.length, 3);

  const wrong = setup({ OPENAI_API_KEY: "sk-verysecretkey123" }, [{ status: 401, body: { error: { message: "Incorrect API key provided: sk-verysecretkey123." } } }]);
  await assert.rejects(wrong.ai.ask(question), (error: Error & { next: string }) => {
    assert.doesNotMatch(`${error.message} ${error.next}`, /verysecret/);
    return failsWith("key_refused", /OPENAI_API_KEY.*platform\.openai\.com/)(error);
  });
  assert.equal(wrong.calls.length, 1);
});

test("other refusals say what to do", async () => {
  const cases: Array<[number, string, RegExp]> = [
    [402, "no_credit", /Add credit/],
    [403, "not_allowed", /OPENROUTER_API_KEY/],
    [404, "unknown_model", /--model/],
    [413, "too_large", /fewer/],
    [400, "request_refused", /too many pictures/],
  ];
  for (const [status, code, words] of cases) {
    const { ai, calls } = setup({ OPENROUTER_API_KEY: "x" }, [{ status, body: { error: { message: "too many pictures" } } }]);
    await assert.rejects(ai.ask(question), failsWith(code, words));
    assert.equal(calls.length, 1);
  }
});

test("a connection that fails is tried again and points to the proxy", async () => {
  const failure = Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
  const { ai, calls } = setup({ OPENAI_API_KEY: "x", HTTPS_PROXY: "http://proxy:1" }, [failure]);
  await assert.rejects(ai.ask(question), failsWith("unreachable", /ECONNREFUSED.*NODE_USE_ENV_PROXY=1/));
  assert.equal(calls.length, 3);
  const stopped = new AbortController();
  stopped.abort();
  await assert.rejects(setup({ OPENAI_API_KEY: "x" }, [failure]).ai.ask({ ...question, signal: stopped.signal }), failsWith("stopped"));
});

test("answers that are no answers are told apart", async () => {
  const env = { OPENAI_API_KEY: "x" };
  assert.equal((await setup(env, [chat("half", {}, "length")]).ai.ask(question)).cutOff, true);
  await assert.rejects(setup(env, [chat("", {}, "length")]).ai.ask(question), failsWith("empty_answer", /thinking/));
  await assert.rejects(setup(env, [chat("", {}, "content_filter")]).ai.ask(question), failsWith("declined"));
  await assert.rejects(setup(env, [{ body: "<html></html>" }]).ai.ask(question), failsWith("bad_answer"));
  await assert.rejects(setup({ ANTHROPIC_API_KEY: "x" }, [{ body: { content: [], stop_reason: "refusal" } }]).ai.ask(question), failsWith("declined"));
});
