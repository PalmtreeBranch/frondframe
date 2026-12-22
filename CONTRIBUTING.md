# Contributing

Bug reports are most useful with `frondframe.json` and the screenshot that went wrong. Use a made-up app or one you may share.

## Set up

You need Node 20.19 or newer and Chrome, Edge, or the Chromium from `node dist/cli.js install-browser`.

```bash
npm ci
npm test
```

`npm test` checks the types, compiles to `.build` and runs everything, including real renders and the MCP server over standard input and output. It takes about half a minute. Without a browser the drawing tests are skipped; with `CI` set they fail instead.

To try a change in your assistant, run `npm run build` and open a new conversation. The [README](README.md#install) says how to add the server.

## Where things are

| Path | What it does |
| --- | --- |
| `src/core` | The design engine: plan format, layouts, text fitting, device frames, prompts, PNG writer. Pure functions, no dependencies, no file access. The hosted version uses the same code. |
| `src/render.ts` | Finds a browser and draws screens in it, without network |
| `src/studio.ts` | A set from start to finish. The server and the commands are both built on it. |
| `src/project.ts`, `src/files.ts` | `frondframe.json`, and every read and write on disk |
| `src/export.ts` | Sizes, languages, folders and limits of the stores |
| `src/mcp.ts` | The MCP server |
| `src/commands.ts` | The command line |
| `src/providers.ts` | The services for people who bring an API key |

## House rules

- The three dependencies stay three. Ask in an issue before adding one.
- `src/core` runs in browsers and on servers, so nothing from Node goes in there.
- The network is for Google Fonts and for the one service a key was set for. Nothing else, and no telemetry.
- On standard output of `frondframe mcp` there is only the protocol. Everything else goes to standard error.
- An error says what happened and what to do next. An assistant reads it too.
- A fix comes with a test that fails without it.
- Look at the pictures. `npm run build && node examples/plant-app/make-preview.mjs` redraws the example, and a changed preview belongs in the pull request.

## Adding things

A store size goes in `src/core/sizes.ts`, a language in `src/core/locales.ts`, a style in `src/core/styles.ts`. A font needs an entry in `src/core/fonts.ts` and its measurements in `src/core/font-metrics.ts`, which `scripts/font-metrics.mjs` writes.
