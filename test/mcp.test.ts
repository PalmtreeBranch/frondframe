import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { cp, mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { after, test, type TestContext } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { readImageInfo } from "../src/core/png.ts";
import { createServer, type ServerOptions } from "../src/mcp.ts";
import { VERSION } from "../src/version.ts";
import { closeStudio, EXAMPLE, EXAMPLE_PLAN, fakeModel, PROGRAM, SHOTS, studioFor, tempFolder } from "./support.ts";

after(closeStudio);

type Answer = { text: string; pictures: Uint8Array[]; failed: boolean; size: number };

const connect = async (t: TestContext, options: ServerOptions) => {
  const server = createServer({ env: {}, ...options });
  const client = new Client({ name: "test", version: "1" });
  const [one, other] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(one), client.connect(other)]);
  t.after(() => client.close());
  const call = async (name: string, args: Record<string, unknown> = {}, onprogress?: (step: { message?: string }) => void): Promise<Answer> => {
    const result = (await client.callTool({ name, arguments: args }, undefined, { timeout: 120_000, onprogress })) as CallToolResult;
    return {
      text: result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n"),
      pictures: result.content.flatMap((part) => (part.type === "image" ? [Buffer.from(part.data, "base64")] : [])),
      failed: result.isError === true,
      size: JSON.stringify(result).length,
    };
  };
  const problem = async (name: string, args: Record<string, unknown>) => {
    const { text, failed } = await call(name, args);
    assert.equal(failed, true, `${name} should fail`);
    return JSON.parse(text) as { error: string; message: string; next?: string };
  };
  return { client, call, problem };
};

const projectIn = (text: string): string => /Project: (.+)/.exec(text)![1]!;

test("the server introduces itself and its tools", async (t) => {
  const { client } = await connect(t, {});
  assert.deepEqual([client.getServerVersion()?.name, client.getServerVersion()?.version], ["frondframe", VERSION]);
  assert.match(client.getInstructions() ?? "", /design_brief/);
  const { tools } = await client.listTools();
  assert.deepEqual(
    tools.map((tool) => tool.name),
    ["list_options", "design_brief", "create_set", "read_set", "update_plan", "read_screen", "update_screen", "read_texts", "apply_translation", "export_set"]
  );
  for (const { name, title, description, inputSchema, annotations } of tools) {
    assert.ok(title && description, name);
    assert.equal(annotations?.readOnlyHint, /^(list|read)_/.test(name), name);
    assert.equal(typeof annotations?.title, "string", `${name} annotation title`);
    assert.equal(typeof annotations?.destructiveHint, "boolean", `${name} destructiveHint`);
    assert.equal(typeof annotations?.idempotentHint, "boolean", `${name} idempotentHint`);
    assert.equal(typeof annotations?.openWorldHint, "boolean", `${name} openWorldHint`);
    // Some assistants refuse a schema that starts with a choice.
    assert.equal(inputSchema.type, "object", name);
    assert.ok(!("anyOf" in inputSchema || "oneOf" in inputSchema || "allOf" in inputSchema), name);
  }
  const withKey = await connect(t, { env: { AI_GATEWAY_API_KEY: "x" } });
  assert.ok((await withKey.client.listTools()).tools.some((tool) => tool.name === "generate_set"));

  const { resources } = await client.listResources();
  assert.deepEqual(
    resources.map((resource) => resource.uri).sort(),
    ["frondframe://catalog/fonts", "frondframe://catalog/locales", "frondframe://catalog/sizes", "frondframe://catalog/styles"]
  );
  const styles = await client.readResource({ uri: "frondframe://catalog/styles" });
  assert.equal(styles.contents[0]?.mimeType, "application/json");
  assert.ok(JSON.parse(String((styles.contents[0] as { text?: string }).text)).styles.length >= 9);

  const { prompts } = await client.listPrompts();
  assert.deepEqual(
    prompts.map((entry) => entry.name).sort(),
    ["audit_store_set", "localize_screenshots", "refresh_style", "store_screenshots"]
  );
  const prompt = await client.getPrompt({ name: "store_screenshots", arguments: { screenshots: SHOTS, app: "A plant app" } });
  const { content } = prompt.messages[0]!;
  assert.ok(content.type === "text" && content.text.includes(SHOTS) && content.text.includes("A plant app") && content.text.includes("design_brief"));
  const localize = await client.getPrompt({ name: "localize_screenshots", arguments: { project: "set", languages: "German, Japanese" } });
  assert.ok(localize.messages[0]!.content.type === "text" && localize.messages[0]!.content.text.includes("apply_translation"));
});

test("questions about sizes, styles and languages need no browser", async (t) => {
  const { client, call } = await connect(t, { base: path.dirname(EXAMPLE) });
  const sizes = (await client.callTool({ name: "list_options", arguments: { topic: "sizes" } })) as CallToolResult;
  assert.equal((sizes.structuredContent as { topic?: string } | undefined)?.topic, "sizes");
  assert.match((await call("list_options", { topic: "sizes" })).text, /1206x2622 .*Apple asks/);
  assert.match((await call("list_options", { topic: "styles" })).text, /Editorial/);
  assert.match((await call("list_options", { topic: "languages" })).text, /German +de/);

  const { resourceTemplates } = await client.listResourceTemplates();
  assert.ok(resourceTemplates.some((entry) => entry.uriTemplate === "frondframe://project/{folder}/plan"));
  const planResource = await client.readResource({ uri: `frondframe://project/${encodeURIComponent(path.basename(EXAMPLE))}/plan` });
  assert.equal(planResource.contents[0]?.mimeType, "application/json");
  assert.equal(JSON.parse(String((planResource.contents[0] as { text?: string }).text)).dimensions, "1320x2868");
});

test("a set from the first question to the files for the stores", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const base = await tempFolder(t);
  await cp(SHOTS, path.join(base, "shots"), { recursive: true });
  const { call, problem } = await connect(t, { studio, base });

  const brief = await call("design_brief", { screenshots: ["shots"], brief: "An app that tells you when to water your plants.", style: "minimal", options: { noShadows: true } });
  const project = projectIn(brief.text);
  assert.equal(project, path.join(base, "shots/frondframe"));
  assert.equal(brief.pictures.length, 3);
  assert.match(brief.text, /tells you when to water[\s\S]*Exactly 3 entries in "screens"[\s\S]*name it as "language"/);
  for (const picture of brief.pictures) assert.equal(readImageInfo(picture)?.type, "jpeg");

  const drawn = await call("create_set", { project, plan: { ...EXAMPLE_PLAN, fonts: { display: "Papyrus", text: "Inter" } } });
  assert.match(drawn.text, /words in English \(US\)/);
  assert.match(drawn.text, /Papyrus is not in the font library/);
  assert.equal(drawn.pictures.length, 1);
  assert.equal(readImageInfo(drawn.pictures[0]!)?.width, 3 * 400 + 2 * 14);
  assert.ok(existsSync(path.join(project, "screens/03.png")));

  const plan = async () => JSON.parse(await readFile(path.join(project, "frondframe.json"), "utf8")).plan;
  const changed = await call("update_plan", { project, changes: { palette: { accent: "#3355ff" }, screens: [{ screen: 2, headline: "Every plant, week by week", emphasis: "week by week" }] } });
  assert.equal(changed.failed, false);
  assert.equal((await plan()).palette.accent, "#3355ff");
  assert.equal((await plan()).palette.paper, "#f4ead1");
  assert.deepEqual((await plan()).screens.map((screen: { headline: string }) => screen.headline), ["Water at the right moment", "Every plant, week by week", "Find light for each corner"]);
  assert.equal((await problem("update_plan", { project, changes: { screens: [{ screen: 7, headline: "x" }] } })).error, "bad_plan");

  const screen = await call("read_screen", { project, screen: 1 });
  assert.equal(screen.pictures.length, 1);
  assert.match(screen.text, /<ff-device[^>]*>/);
  assert.doesNotMatch(screen.text, /base64/);
  const html = /<div[\s\S]*<\/div>/.exec(screen.text)![0];
  assert.match((await problem("update_screen", { project, screen: 1, html: html.replace(/<ff-device[^>]*>(<\/ff-device>)?/, "") })).error, /device_missing/);
  const edited = await call("update_screen", { project, screen: 1, html: html.replace("Three plants are thirsty today", "Three plants are waiting") });
  assert.equal(edited.failed, false);
  assert.match((await call("read_screen", { project, screen: 1 })).text, /changed by hand[\s\S]*Three plants are waiting/);
  assert.match((await call("update_plan", { project, changes: { palette: { paper: "#e3efe0" } } })).text, /Changed by hand before[^\n]*screen 1/);
  assert.equal((await problem("create_set", { project, plan: EXAMPLE_PLAN })).error, "has_changes");

  const words = await call("read_texts", { project, languages: ["de", "ar"] });
  assert.match(words.text, /German \(Deutsch, de[^)]*\)[\s\S]*right to left/);
  const texts = JSON.parse(/^\[\{"id".*\]$/m.exec(words.text)![0]) as Array<{ id: string; text: string }>;
  assert.ok(texts.some(({ text }) => text === "Three plants are waiting"));
  const german = await call("apply_translation", { project, language: "de-DE", texts: Object.fromEntries(texts.slice(0, -1).map(({ id, text }) => [id, text.replace(/plants?/i, "Pflanze")])) });
  assert.match(german.text, /German is drawn[\s\S]*Not translated into German yet: "Measure first/);
  assert.ok(existsSync(path.join(project, "screens/de-DE/01.png")));
  assert.equal((await problem("apply_translation", { project, language: "German", texts: { "9-ffff": "x" } })).error, "unknown_texts");

  const steps: string[] = [];
  const files = await call("export_set", { project }, (step) => void steps.push(step.message ?? ""));
  assert.match(files.text, /^12 files in /);
  assert.equal((await readdir(path.join(project, "export/screenshots/de-DE"))).length, 6);
  assert.equal(steps.length, 4);
  assert.equal((await problem("export_set", { project, sizes: ["1080x1920"] })).error, "wrong_device");

  const state = JSON.parse((await call("read_set", { project })).text);
  assert.deepEqual([state.changedByHand, state.translations, state.options], [[{ screen: 1, dimensions: "1320x2868" }], ["German"], { selectedStyle: "Modern Minimalist", noShadows: true }]);
  assert.match((await call("update_screen", { project, screen: 1, reset: true })).text, /follows the plan again/);
  for (const answer of [brief, drawn, changed, screen, edited, words, german, files]) assert.ok(answer.size < 1_000_000, "some assistants stop at 1 MB");
});

test("words in another language are filed under that language", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const { call, problem } = await connect(t, { studio, base: await tempFolder(t) });
  const brief = await call("design_brief", { screenshots: [SHOTS], brief: "Eine App für Pflanzen.", folder: "set" });
  const project = projectIn(brief.text);
  assert.equal((await problem("create_set", { project, plan: EXAMPLE_PLAN, language: "Klingon" })).error, "unknown_language");
  assert.match((await call("create_set", { project, plan: EXAMPLE_PLAN, language: "de" })).text, /words in German/);
  assert.match((await call("export_set", { project, sizes: ["1206x2622"] })).text, /3 files in screenshots[\\/]de-DE/);
  const told = await call("design_brief", { screenshots: [SHOTS], brief: "x", folder: "told", language: "sv" });
  assert.match(told.text, /Write every headline and second line in Swedish/);
  assert.doesNotMatch(told.text, /name it as "language"/);
});

test("several versions get a folder and a direction each", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const base = await tempFolder(t);
  const { call } = await connect(t, { studio, base });
  const { text } = await call("design_brief", { screenshots: [SHOTS], brief: "A plant app.", folder: "sets", versions: 3 });
  for (const name of ["1-clear", "2-bold", "3-expressive"]) {
    assert.ok(text.includes(path.join(base, "sets", name)));
    assert.ok(existsSync(path.join(base, "sets", name, "frondframe.json")));
  }
});

test("problems say what to do, and nothing outside is touched", async (t) => {
  const base = await tempFolder(t);
  const { client, problem } = await connect(t, { base });
  await writeFile(path.join(base, "fake.png"), "hello");
  await mkdir(path.join(base, "empty"));
  const cases: Array<[string, Record<string, unknown>, string]> = [
    ["design_brief", { screenshots: ["pasted.png"], brief: "x" }, "file_not_found"],
    ["design_brief", { screenshots: ["fake.png"], brief: "x" }, "not_a_picture"],
    ["design_brief", { screenshots: ["empty"], brief: "x" }, "no_pictures"],
    ["design_brief", { screenshots: [SHOTS], brief: "x", style: "baroque" }, "unknown_style"],
    ["design_brief", { screenshots: [SHOTS], brief: "x", device: "ipad", dimensions: "1320x2868" }, "size_mismatch"],
    ["read_set", { project: "empty" }, "project_not_found"],
    ["update_plan", { project: "empty", changes: {} }, "project_not_found"],
  ];
  for (const [name, args, error] of cases) {
    const answer = await problem(name, args);
    assert.equal(answer.error, error);
    assert.ok(answer.message && answer.next, `${error} has advice`);
  }
  assert.deepEqual((await readdir(base)).sort(), ["empty", "fake.png"]);

  // A project that points out of its folder.
  await cp(EXAMPLE, path.join(base, "set"), { recursive: true });
  const file = path.join(base, "set/frondframe.json");
  await writeFile(file, (await readFile(file, "utf8")).replace("screenshots/01-today.png", "../fake.png"));
  assert.equal((await problem("read_set", { project: "set" })).error, "outside_folder");

  const wrong = (await client.callTool({ name: "create_set", arguments: { project: 5 } })) as CallToolResult;
  assert.equal(wrong.isError, true);
});

test("generate_set works on the person's own key", async (t) => {
  const studio = await studioFor(t);
  if (!studio) return;
  const model = fakeModel(() => EXAMPLE_PLAN);
  const { call } = await connect(t, { studio, base: await tempFolder(t), env: { AI_GATEWAY_API_KEY: "vck_topsecret" }, createAi: model.createAi });
  const answer = await call("generate_set", { screenshots: [SHOTS], brief: "A plant app.", folder: "set", model: "meta/muse-ember-1.1" });
  assert.match(answer.text, /Designed by meta\/muse-ember-1\.1 through [^:]+: 1 call, 1,000 tokens in, 500 out, \$0\.01/);
  assert.doesNotMatch(answer.text, /topsecret/);
  assert.equal(answer.pictures.length, 1);
  assert.equal(model.prompts[0]!.images, 3);
  assert.match(model.prompts[0]!.user, /English \(US\)/);

  const noBrowserModel = fakeModel(() => EXAMPLE_PLAN);
  const broken = await connect(t, { base: await tempFolder(t), env: { AI_GATEWAY_API_KEY: "vck_topsecret", FRONDFRAME_BROWSER: "/no/such/browser" }, createAi: noBrowserModel.createAi });
  assert.equal((await broken.problem("generate_set", { screenshots: [SHOTS], brief: "A plant app.", folder: "set" })).error, "browser_not_started");
  assert.equal(noBrowserModel.prompts.length, 0);
});

/** The program itself, as an assistant starts it. */
const start = (t: TestContext, base: string) => {
  const chromium = "/opt/pw-browsers/chromium";
  const env = { ...process.env, CLAUDE_PROJECT_DIR: base, ...(!process.env.FRONDFRAME_BROWSER && existsSync(chromium) ? { FRONDFRAME_BROWSER: chromium } : {}) };
  const child = spawn(process.execPath, [...PROGRAM, "mcp"], { env, stdio: ["pipe", "pipe", "pipe"] });
  t.after(() => child.kill("SIGKILL"));
  const said = { output: "", problems: "" };
  const ended = new Promise<number | null>((resolve) => child.once("exit", resolve));
  const waiting = new Map<number, (message: { result?: any; error?: unknown }) => void>();
  child.stderr.on("data", (data) => (said.problems += data));
  child.stdout.on("data", (data) => {
    said.output += data;
    for (const line of said.output.split("\n").slice(0, -1)) {
      if (!line.startsWith("{")) continue;
      const message = JSON.parse(line);
      waiting.get(message.id)?.(message);
      waiting.delete(message.id);
    }
  });
  let id = 0;
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const ask = (method: string, params: object) =>
    new Promise<any>((resolve, reject) => {
      id += 1;
      waiting.set(id, ({ result, error }) => (error ? reject(new Error(JSON.stringify(error))) : resolve(result)));
      void ended.then((code) => reject(new Error(`The server ended with ${code}. ${said.problems}`)));
      send({ id, method, params });
    });
  const hello = async () => {
    const answer = await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test", version: "1" } });
    send({ method: "notifications/initialized" });
    return answer;
  };
  return { child, said, ended, ask, hello };
};

test("over standard input and output there is nothing but the protocol", async (t) => {
  if (!(await studioFor(t))) return;
  const base = await tempFolder(t);
  const { child, said, ended, ask, hello } = start(t, base);
  assert.equal((await hello()).serverInfo.name, "frondframe");
  const brief = await ask("tools/call", { name: "design_brief", arguments: { screenshots: [SHOTS], brief: "A plant app.", folder: "set" } });
  assert.equal(brief.isError, undefined, JSON.stringify(brief).slice(0, 600));
  const drawn = await ask("tools/call", { name: "create_set", arguments: { project: "set", plan: EXAMPLE_PLAN } });
  assert.equal(drawn.isError, undefined, JSON.stringify(drawn).slice(0, 600));
  const { width, height, alpha } = readImageInfo(await readFile(path.join(base, "set/screens/01.png")))!;
  assert.deepEqual([width, height, alpha], [1320, 2868, false]);

  child.stdin.end();
  assert.equal(await ended, 0, said.problems);
  const lines = said.output.split("\n").filter(Boolean);
  assert.equal(lines.length, 3);
  for (const line of lines) assert.equal(JSON.parse(line).jsonrpc, "2.0");
});

test("the server ends when it is told to, also with a browser open", { skip: process.platform === "win32" }, async (t) => {
  if (!(await studioFor(t))) return;
  const base = await tempFolder(t);
  await cp(EXAMPLE, path.join(base, "set"), { recursive: true });
  const { child, ended, ask, hello } = start(t, base);
  await hello();
  assert.equal((await ask("tools/call", { name: "read_set", arguments: { project: "set" } })).isError, undefined);
  child.kill("SIGTERM");
  assert.equal(await ended, 143);
});

test("Streamable HTTP MCP serves /health, enforces Bearer token and Origin guards, and answers JSON-RPC", async (t) => {
  const { startMcpHttpServer } = await import("../src/mcp-http.ts");
  await assert.rejects(startMcpHttpServer({ host: "0.0.0.0", port: 0 }), (err: Error & { code?: string }) => err.code === "token_required");

  // Authenticated mode
  const authed = await startMcpHttpServer({ host: "127.0.0.1", port: 0, token: "s3cr3t-token", env: {} });
  t.after(() => authed.close());

  const health = await fetch(authed.healthUrl);
  assert.equal(health.status, 200);
  const healthBody = (await health.json()) as { ok: boolean; auth: boolean; transport: string };
  assert.deepEqual([healthBody.ok, healthBody.auth, healthBody.transport], [true, true, "streamable-http"]);

  const unauth = await fetch(authed.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal(unauth.status, 401);

  const wrong = await fetch(authed.url, { method: "POST", headers: { authorization: "Bearer nope", "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal(wrong.status, 401);

  const okList = await fetch(authed.url, {
    method: "POST",
    headers: { authorization: "Bearer s3cr3t-token", "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(okList.status, 200);
  assert.equal(okList.headers.get("access-control-allow-origin"), "*");
  assert.match(okList.headers.get("access-control-expose-headers") ?? "", /WWW-Authenticate/);
  const listText = await okList.text();
  assert.match(listText, /"design_brief"/);
  assert.match(listText, /"export_set"/);

  const preflightAuthed = await fetch(authed.url, { method: "OPTIONS", headers: { origin: "https://claude.ai" } });
  assert.equal(preflightAuthed.status, 204);
  assert.equal(preflightAuthed.headers.get("access-control-allow-origin"), "*");
  assert.match(preflightAuthed.headers.get("access-control-allow-headers") ?? "", /Authorization/);

  // Unauthenticated loopback mode rejects cross-origin browser requests and reflects allowed loopback origins
  const local = await startMcpHttpServer({ host: "127.0.0.1", port: 0, env: {} });
  t.after(() => local.close());
  const evilPreflight = await fetch(local.url, { method: "OPTIONS", headers: { origin: "https://evil.example" } });
  assert.equal(evilPreflight.status, 403);
  const localPreflight = await fetch(local.url, { method: "OPTIONS", headers: { origin: "http://127.0.0.1:5173" } });
  assert.equal(localPreflight.status, 204);
  assert.equal(localPreflight.headers.get("access-control-allow-origin"), "http://127.0.0.1:5173");

  const evilOrigin = await fetch(local.url, {
    method: "POST",
    headers: { origin: "https://evil.example", "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  assert.equal(evilOrigin.status, 403);

  const okLocal = await fetch(local.url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "resources/read", params: { uri: "frondframe://catalog/sizes" } }),
  });
  assert.equal(okLocal.status, 200);
  assert.match(await okLocal.text(), /1320x2868/);

  // Bad percent-encoding on project-plan resource returns JSON-RPC error instead of unhandled crash
  const badUri = await fetch(local.url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 3, method: "resources/read", params: { uri: "frondframe://project/%E0%A4%A/plan" } }),
  });
  assert.equal(badUri.status, 200);
  assert.match(await badUri.text(), /not a valid URL-encoded project path/);
});
