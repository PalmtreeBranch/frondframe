# Security Policy

## Reporting a vulnerability

Please do not open a public issue for security vulnerabilities.

Instead, report it privately via [GitHub Security Advisories](https://github.com/PalmtreeBranch/frondframe/security/advisories/new) with:

- A description of the issue and potential impact
- Steps to reproduce (a minimal `frondframe.json`, HTML snippet, or command)
- Your Node.js and FrondFrame versions

We aim to acknowledge reports within 48 hours and coordinate a fix before disclosure.

## Security model

FrondFrame is designed to run locally on your machine with minimal network access:

- The browser context used for rendering blocks all network requests (`--host-resolver-rules=MAP * ~NOTFOUND`, `--no-proxy-server`, and request interception).
- Only `https://fonts.googleapis.com/css2` and `https://fonts.gstatic.com` are fetched on the host side and fulfilled into the page.
- API keys (`AI_GATEWAY_API_KEY`, `OPENROUTER_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `FRONDFRAME_API_KEY`) are read from environment variables, never saved to `frondframe.json`, and redacted from error messages.
- Project file reads and writes are constrained inside the project folder and defend against path traversal and symlink escapes.
- HTML edits pass through `src/core/finish.ts`, which strips scripts, event handlers, embedded objects, and unsafe CSS URLs, and `src/core/document.ts` enforces a strict Content Security Policy.
- There is no telemetry.
