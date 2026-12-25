# Changelog

All notable changes to FrondFrame are documented here. This project follows [Semantic Versioning](https://semver.org/).

## Unreleased

### Security
- Hardened CSS URL sanitization in `src/core/finish.ts` against multi-argument `image-set()`/`image()` and CSS comment/hex-escape bypasses.
- Tightened nonced Content Security Policy in `src/core/document.ts` to disallow wildcard external images by default (`data: blob:` only, opt-in `allowExternalImages`) and added configurable `parentOrigin` for `FF_READY` `postMessage`.

### Added
- Exposed browser-safe pure design engine as `frondframe/core` (`src/core/index.ts` and `package.json` `"./core"` export) with a boundary test ensuring zero `node:*` or third-party imports.
- Extracted `ProjectStore` interface (`FsProjectStore` default) for pluggable storage backends in `Studio`.
- Added configurable `parallelPages`, injectable `fontCache` (with `DiskFontCache` for CLI/offline reuse and bounded LRU eviction), and byte-capped `#material` cache.
- Added `frondframe validate <project>` command to check project JSON, screenshots, translations, and store limits without launching a browser.
- Added `--size <WxH>` flag to `frondframe edit` to edit/reset aspect-ratio-specific overrides.
- Added JPEG EXIF orientation detection in `src/core/png.ts`.
- Added `SECURITY.md`, `CHANGELOG.md`, `Dockerfile`, and `.github/workflows/release.yml` for npm publishing and headless CI rendering.

### Fixed
- Implemented the `glass` finish styling in `src/core/compose.ts`.
- Fixed `avoidCropping` to prevent cropping on `flip` and `noText` layouts.
- Checked browser availability before calling the model in MCP `generate_set`.
- Eliminated redundant re-renders in CLI `render` and MCP `export_set`.
- Disposed Playwright `APIRequestContext` on browser crash/disconnect recovery.
- Normalized translation staleness checks to match tag-stripped plain-text keys.
- Used Unicode-safe code-point matching when slicing emphasis ranges.
- Scoped `FRONDFRAME_MODEL` overrides cleanly with explicit `--provider`, added configurable `FRONDFRAME_MAX_TOKENS` for custom servers, and capped upstream LLM response sizes.
- Wrapped malformed `file://` URIs in `FrondFrameError`.

## 0.1.0 — 2026-12-22

- Initial open-source release: pure layout engine, Chromium renderer, stdio MCP server, BYOK CLI, 57 locales, 12 portrait store sizes, and fastlane-compatible export.
