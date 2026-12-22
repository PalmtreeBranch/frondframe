import { FONT_LIBRARY } from "./core/fonts.ts";
import { LAYOUTS } from "./core/layout.ts";
import { LOCALES } from "./core/locales.ts";
import { STORE_LIMITS, STORE_SIZES } from "./core/sizes.ts";
import { DESIGN_STYLES } from "./core/styles.ts";

/** What there is to choose from, as plain text for people and assistants. */

const rows = (lines: string[][]): string => {
  const widths = lines[0]!.map((_, column) => Math.max(...lines.map((line) => line[column]!.length)));
  return lines.map((line) => line.map((cell, column) => (column === line.length - 1 ? cell : cell.padEnd(widths[column]!))).join("  ").trimEnd()).join("\n");
};

/** Choices about the design, with the name of the flag on the command line. */
export const DESIGN_CHOICES = {
  avoidCropping: { flag: "avoid-cropping", text: "Show the whole device on every screen." },
  avoidCovering: { flag: "avoid-covering", text: "Nothing may cover the app, so no enlarged parts." },
  noShadows: { flag: "no-shadows", text: "No shadows and no glow." },
  cleanBackground: { flag: "clean-background", text: "Plain backgrounds without shapes." },
  largeTypography: { flag: "large-type", text: "Very large headlines with few words." },
  noText: { flag: "no-text", text: "No words at all." },
  monochrome: { flag: "monochrome", text: "Tints and shades of one color." },
} as const;

export const TOPICS = ["sizes", "styles", "layouts", "fonts", "languages", "choices"] as const;
export type Topic = (typeof TOPICS)[number];

const TEXTS: Record<Topic, () => string> = {
  sizes: () =>
    `${rows(STORE_SIZES.map((size) => [size.dimensions, size.label, `${size.primary ? "default for this device. " : ""}${size.note ?? ""}`.trim()]))}\n\n` +
    `The App Store takes ${STORE_LIMITS["app-store"].min} to ${STORE_LIMITS["app-store"].max} pictures per display size, Google Play ${STORE_LIMITS["google-play"].min} to ${STORE_LIMITS["google-play"].max} per kind of device.`,
  styles: () => `${rows(DESIGN_STYLES.map((style) => [style.name, style.summary]))}\n\nWithout a style, the design follows the app. Any other wish belongs in the brief.`,
  layouts: () => rows(Object.entries(LAYOUTS)),
  fonts: () => `${rows(FONT_LIBRARY.map((font) => [font.family, `${font.kind}${font.text ? ", also for small text" : ""}`, font.character]))}\n\nAll of them come from Google Fonts.`,
  languages: () =>
    `${rows([["Language", "Tag", "App Store", "Google Play"], ["English (US)", "en-US", "en-US", "en-US"], ...LOCALES.map((locale) => [locale.name, locale.tag, locale.appStore ?? "-", locale.googlePlay ?? "-"])])}\n\nNames, tags and store codes are all accepted.`,
  choices: () => rows(Object.entries(DESIGN_CHOICES).map(([name, { flag, text }]) => [name, `--${flag}`, text])),
};

export const describeTopic = (topic: Topic): string => TEXTS[topic]();
