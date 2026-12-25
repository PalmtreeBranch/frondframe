# FrondFrame

Give Claude, Codex or Copilot a folder of screenshots from your app and get finished App Store and Google Play pictures back: headline, device frame, background, exact pixel sizes, translations. It runs on your own computer, and your assistant does the design work on the subscription you already pay for.

![Three store pictures for a plant app. Each has a headline and a phone, on a background that runs through all three.](examples/plant-app/preview.jpg)

The plant app is made up. Everything around its [three plain screenshots](examples/plant-app) was drawn from one short plan.

If you'd rather not run anything yourself, there is a hosted version at [frondframe.io](https://frondframe.io).

## Install

You need Node 20.19 or newer, and Chrome or Edge.

From npm (once published):

```bash
claude mcp add --scope user frondframe -- npx -y frondframe mcp
```

Or from source:

```bash
git clone https://github.com/PalmtreeBranch/frondframe.git
cd frondframe
npm ci
```

Then add it to your assistant. For Claude Code, run this in the same folder:

```bash
claude mcp add --scope user frondframe -- node "$PWD/dist/cli.js" mcp
```

Now open a new conversation anywhere and [say what you want](#what-to-ask). If running from source, keep the folder because the program runs from there.

`frondframe doctor` (or `node dist/cli.js doctor`) shows whether something is missing. If you have neither Chrome nor Edge, run `frondframe install-browser` once. To update a source install, run `git pull` and `npm ci`.

For headless Linux CI, a minimal [Dockerfile](Dockerfile) is included:

```bash
docker build -t frondframe .
docker run --rm -v "$PWD:/work" -w /work frondframe render my-set --strict
```

To build a web editor or custom pipeline on top of the pure, browser-safe design engine (zero dependencies, no Node APIs), import from `frondframe/core`.

## Other assistants

They need the full path of the program. `node dist/cli.js mcp --help` prints these settings with your path filled in.

### Claude Desktop

Open Settings, Developer, Edit Config and add this to `claude_desktop_config.json`. Then restart the app. If it can't find `node`, use the full path that `which node` prints.

```json
{
  "mcpServers": {
    "frondframe": {
      "command": "node",
      "args": ["/path/to/frondframe/dist/cli.js", "mcp"]
    }
  }
}
```

### Codex

```bash
codex mcp add frondframe -- node "$PWD/dist/cli.js" mcp
```

Codex gives a tool 60 seconds to finish, and an export in 20 languages takes half of that. Give it more time in `~/.codex/config.toml`:

```toml
[mcp_servers.frondframe]
command = "node"
args = ["/path/to/frondframe/dist/cli.js", "mcp"]
tool_timeout_sec = 300
```

### VS Code

For Copilot in every workspace, use `~/.copilot/mcp-config.json`. For one workspace, use `.mcp.json` in its root.

```json
{
  "mcpServers": {
    "frondframe": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/frondframe/dist/cli.js", "mcp"],
      "tools": ["*"]
    }
  }
}
```

### Grok Build, formerly Cursor

Use `~/.cursor/mcp.json`, or `.cursor/mcp.json` in a project.

```json
{
  "mcpServers": {
    "frondframe": {
      "type": "stdio",
      "command": "node",
      "args": ["/path/to/frondframe/dist/cli.js", "mcp"]
    }
  }
}
```

Any other assistant that speaks MCP over standard input and output works too. The command is `node /path/to/frondframe/dist/cli.js mcp`.

## What to ask

> Make App Store screenshots for my app. The raw ones are in ~/Desktop/shots, in the right order. It's for people who forget to water their plants. Calm and friendly, nothing techy.

The assistant looks at your screenshots, writes a plan and gets a preview back. It is told to judge that preview and improve it before you see it. Then you talk:

> The second headline is too long. And can the phone in the last one stand straight?

> German and Japanese as well, please. Then export everything.

Give it paths. Pictures pasted into the chat never reach the server.

`frondframe mcp-config all` prints ready-to-paste settings for Claude Desktop, Claude Code, ChatGPT, GitHub Copilot, Cursor, VS Code, and Antigravity.

To run over Streamable HTTP instead of stdio:

```bash
frondframe mcp --http --port 3847
# For remote access, a Bearer token is required:
frondframe mcp --http --host 0.0.0.0 --token "$FRONDFRAME_MCP_TOKEN"
```

The MCP server exposes catalog resources (`frondframe://catalog/styles`, `sizes`, `locales`, `fonts`), prompts (`store_screenshots`, `localize_screenshots`, `audit_store_set`, `refresh_style`), and full tool annotations.

Additional CLI commands:

```bash
frondframe init my-shots --style editorial     # starter frondframe.json, no API key
frondframe validate my-shots/frondframe        # fast CI check, no browser
frondframe preview my-shots/frondframe         # side-by-side preview.png (or --html)
frondframe render my-shots/frondframe --format jpeg --quality 88
```

Custom local brand fonts (`.woff2`, `.ttf`, `.otf`) can be placed inside the project folder and referenced via `plan.fonts.displayFile` / `plan.fonts.textFile` for 100% offline rendering.

Everything about a set is in one folder, called `frondframe` and placed next to your screenshots unless you name another:

```
frondframe/
  frondframe.json    the plan, your changes, the translations
  screenshots/       copies of your screenshots
  screens/           the pictures as they look now
  export/            the files for the stores
```

Come back a month later, name the folder, and the assistant goes on from there.

<details>
<summary>The tools behind it</summary>

| Tool | What it does |
| --- | --- |
| `design_brief` | Starts a set. Returns the planning instructions and the screenshots, for the assistant to look at. |
| `create_set` | Draws the set from the assistant's plan and returns a preview |
| `read_set` | Opens a set from an earlier conversation |
| `update_plan` | Changes words, colors, fonts, sizes, layouts or the order of the screens |
| `read_screen`, `update_screen` | One screen as HTML, for changes a plan can't express |
| `read_texts`, `apply_translation` | The words with the room each one has, and back in another language |
| `export_set` | Writes the files at the sizes the stores want |
| `list_options` | Sizes, styles, layouts, fonts, languages |
| `generate_set` | Lets another model write the plan. Only there when an API key is set. |

</details>

## Upload

An export has the folders that [fastlane](https://fastlane.tools) uploads from:

```
export/screenshots/de-DE/iphone-1320x2868_01.png
export/metadata/android/de-DE/images/phoneScreenshots/android-1080x1920_01.png
```

Ask for your own `fastlane` folder instead and the files land where they belong. Other files in it stay. Without fastlane, drag them into App Store Connect or the Play Console.

| Device | Sizes, the first one is used unless you say otherwise |
| --- | --- |
| iPhone | 1320x2868, 1290x2796, 1260x2736, 1284x2778, 1242x2688, 1206x2622, 1179x2556 |
| iPad | 2064x2752, 2048x2732 |
| Android phone | 1080x1920, 1080x2400 |
| Android tablet | 1440x2560 |

For an iPhone set the export also writes 1206x2622, because Apple [asks for at least one picture](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications) in the 6.3-inch size. The files are PNG without transparency. If a set breaks a limit, such as [Google Play's 2 to 8 pictures](https://support.google.com/googleplay/android-developer/answer/9866151), the export says so.

## Without an assistant

The same thing works from the command line, with an API key of your own. A model writes the plan, you pay the provider, and the drawing happens on your computer.

Run `npm link` once in the FrondFrame folder, and `frondframe` is a command that works everywhere. If your computer doesn't allow that, write `node /path/to/frondframe/dist/cli.js` in its place.

```bash
export AI_GATEWAY_API_KEY=your-key
frondframe generate ./screenshots --out store --brief "For people who forget to water their plants. Calm and friendly."
frondframe edit store "Warmer colors, and bigger headlines"
frondframe edit store --screen 2 "Move the phone a little to the right"
frondframe translate store --languages German,Japanese
frondframe render store
```

`render` needs no key, and neither does `edit store --screen 2 --reset`, which takes back what was changed on that picture. In a build script, `frondframe render store --out fastlane --strict` redraws everything and fails when there is something you should look at. `frondframe --help` lists the other commands, and `doctor` tells you what is missing.

| Set this | Writes the plan | Edits and translates |
| --- | --- | --- |
| `AI_GATEWAY_API_KEY` ([Vercel AI Gateway](https://vercel.com/docs/ai-gateway/authentication)) | Claude Opus 5.6 | Claude Sonnet 5.6 |
| `OPENROUTER_API_KEY` ([OpenRouter](https://openrouter.ai/settings/keys)) | Claude Opus 5.6 | Claude Sonnet 5.6 |
| `ANTHROPIC_API_KEY` ([Anthropic](https://platform.claude.com/settings/keys)) | Claude Opus 5.6 | Claude Sonnet 5.6 |
| `OPENAI_API_KEY` ([OpenAI](https://platform.openai.com/api-keys)) | GPT-6.2 Sol | GPT-6.2 Sol |
| `GEMINI_API_KEY` ([Google](https://aistudio.google.com/apikey)) | Gemini Helium | Gemini Helium |
| `FRONDFRAME_BASE_URL` and `FRONDFRAME_MODEL` | your model | your model |

With several keys the first one in this table is used, and `--provider` picks another. `--model` replaces the model. The last row is for any server that speaks the OpenAI format: `http://localhost:11434/v1` for Ollama, `http://localhost:1234/v1` for LM Studio. It goes first when it is set, takes `FRONDFRAME_API_KEY` if the server wants a key, and needs a model that understands pictures.

### What it costs

Measured on December 22, 2026 through the Vercel AI Gateway, with three apps of three screenshots each.

| Model | A set of three | One change | One language | Looks, 0 to 10 |
| --- | --- | --- | --- | --- |
| Claude Opus 5.6 | $0.042, 8 s | $0.013 to 0.022 | | 8.0 |
| Claude Sonnet 5.6 | $0.028, 11 s | $0.008 to 0.012 | $0.005 to 0.007 | 7.7 |
| Gemini Helium | $0.023, 13 s | | | 7.3 |
| Muse Ember 1.1 | $0.001, 8 s | under $0.001 | under $0.001 | 7.2 |
| GPT-6.2 Sol | $0.018, 9 s | $0.005 | | 6.8 |
| GPT-6.1 Terra | $0.007, 7 s | $0.003 | $0.001 to 0.003 | 6.7 |
| Gemini 3.8 Flash | $0.007, 6 s | $0.003 | $0.001 | 6.7 |
| Claude Haiku 5.5 | $0.001, 3 s | under $0.001 | $0.001 | 5.3 |

An empty cell was not measured. The last column is a small test and should be read as one: nine pictures per model and a single judge. The judge didn't know who made what, but it was itself a Claude model.

If you want it cheap, take Muse Ember 1.1: `--model meta/muse-ember-1.1` with the AI Gateway or OpenRouter. The five test edits included "text at the bottom, phone at the top", which GPT-6.2 Sol, GPT-6.1 Terra and Haiku 5.5 got wrong.

## Make it yours

Say what you want in your own words, or name a style: Modern Minimalist, Editorial, Clean Corporate, Dark & Elegant, Playful & 3D, Neo-Brutalism, Glassmorphism, Retro / Vintage, Cyberpunk / Neon. Without one, the design follows the app.

A few wishes are switches, because they have to hold on every screen: show the whole device, let nothing cover the app, no shadows, plain backgrounds, very large headlines, no words, one color. On the command line they are `--avoid-cropping`, `--avoid-covering`, `--no-shadows`, `--clean-background`, `--large-type`, `--no-text` and `--monochrome`.

### The plan

`frondframe.json` is meant to be read and edited. This is the heart of the example:

```json
"plan": {
  "concept": "Sunlight travels along a windowsill, from one picture to the next.",
  "fonts": { "display": "Bricolage Grotesque", "text": "Inter" },
  "type": { "weight": 700, "case": "sentence", "align": "left", "emphasis": "marker" },
  "size": { "headline": 1, "device": 1 },
  "palette": { "paper": "#f4ead1", "ink": "#17301f", "deep": "#1c4a30", "onDeep": "#f6f1df", "accent": "#eba93b" },
  "screens": [
    {
      "headline": "Water at the right moment",
      "emphasis": "right moment",
      "subheadline": "Three plants are thirsty today",
      "layout": "lift",
      "tone": "paper"
    }
  ]
}
```

| Field | Values |
| --- | --- |
| `fonts` | Any of the names in `frondframe fonts` |
| `type.emphasis` | How the words in `emphasis` stand out: `none`, `color`, `marker`, `underline` or `italic` |
| `size` | Makes headlines or devices larger or smaller on every screen, from 0.75 to 1.25 |
| `palette` | Two backgrounds, `paper` and `deep`, the text on each, and one accent. Text that would be hard to read is corrected. |
| `finish` | `flat`, `outline`, `glass` or `glow` |
| `backdrop` | Circles, rings and paths on one canvas as wide as the whole set, so a shape can run from one picture into the next |
| `layout` | `hero`, `full`, `flip`, `lift`, `tilt` or `statement`, see `frondframe layouts` |
| `tone` | The background of a screen: `paper`, `deep` or `accent` |
| `frame` | The device: `black` or `silver` |
| `focus` | The part of the screenshot that `lift` enlarges, in percent. It is moved to the nearest edges of the interface, so a rough guess will do. The enlarged part covers whole lines of the screen below it, never half a word. |

Change something, run `frondframe render` with the name of the folder, and look in `screens`.

## How it works

The assistant or the model decides what a designer decides: the idea, the colors, the fonts, the words, which layout goes where. It never places a pixel. The layout is computed from measured font widths, so a headline that is too long gets smaller instead of running into the phone. The screens are drawn as HTML in your browser, in the background, and saved at the exact size.

Because the plan and the drawing are separate, another size or language is laid out again rather than stretched.

The device frames are drawn in code. They are not artwork from Apple or Google.

### What leaves your computer

With an assistant, your screenshots and what you say about the app go to the model behind it, like everything else you show it. With your own key, they go to the service that key belongs to. Anthropic keeps requests to Claude Opus 5.6 [for 30 days](https://support.claude.com/en/articles/15425996-data-retention-practices-for-covered-models). An account that has this turned off usually gets an error instead: choose Claude Sonnet 5.6 with `--model`, which has no such rule.

Apart from that, the program only fetches fonts from Google Fonts. There is no telemetry. Keys are read from the environment and are never printed or saved. The page that draws your screens has no network access.

## Limits

- Portrait pictures for phones and tablets. No landscape, no Mac, watch or TV.
- Up to 10 screenshots per set, as PNG, JPEG or WebP.
- It needs a Chromium-based browser and, while drawing, a connection to Google Fonts. Fonts that can't be loaded are replaced and reported.
- The app in the picture keeps its language. For a translated set, take screenshots in that language and name them when you ask for the translation, or pass them to `translate` with `--images`.
- It writes files. It doesn't upload them.

## Contribute

[CONTRIBUTING.md](CONTRIBUTING.md) says where things are and how to run the tests.

## License

[MIT](LICENSE). The fonts belong to their makers and come from Google Fonts under open licenses.
