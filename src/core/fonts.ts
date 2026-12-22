/**
 * Fonts a design may use, all from Google Fonts under open licenses. A short
 * list with clear characters gives better results than an open choice, and
 * every entry is known to load.
 */

export type FontEntry = {
  family: string;
  /** The part after `family=Name:` in a Google Fonts CSS request. */
  axes: string;
  kind: "sans" | "serif" | "display" | "mono";
  /** One line the model reads when it chooses. */
  character: string;
  /** Weights that suit headlines. */
  weights: [number, number];
  italic?: boolean;
  /** Fine for sentences as well as headlines. */
  text?: boolean;
};

export const FONT_LIBRARY: readonly FontEntry[] = [
  { family: "Inter", axes: "ital,opsz,wght@0,14..32,100..900;1,14..32,100..900", kind: "sans", character: "neutral, precise, disappears behind the product", weights: [500, 800], italic: true, text: true },
  { family: "Inter Tight", axes: "ital,wght@0,100..900;1,100..900", kind: "sans", character: "neutral and compact, strong at large sizes", weights: [500, 800], italic: true, text: true },
  { family: "DM Sans", axes: "ital,opsz,wght@0,9..40,100..1000;1,9..40,100..1000", kind: "sans", character: "soft geometric, friendly and calm", weights: [500, 800], italic: true, text: true },
  { family: "Figtree", axes: "ital,wght@0,300..900;1,300..900", kind: "sans", character: "clean and warm, good for everyday apps", weights: [600, 900], italic: true, text: true },
  { family: "Manrope", axes: "wght@200..800", kind: "sans", character: "modern and technical without being cold", weights: [600, 800], text: true },
  { family: "Plus Jakarta Sans", axes: "ital,wght@0,200..800;1,200..800", kind: "sans", character: "bright and confident, suits consumer finance", weights: [600, 800], italic: true, text: true },
  { family: "Outfit", axes: "wght@100..900", kind: "sans", character: "round geometric, simple and young", weights: [500, 800], text: true },
  { family: "Rubik", axes: "ital,wght@0,300..900;1,300..900", kind: "sans", character: "rounded corners, sturdy and playful", weights: [600, 900], italic: true, text: true },
  { family: "Nunito", axes: "ital,wght@0,200..1000;1,200..1000", kind: "sans", character: "soft and round, suits children and wellbeing", weights: [700, 1000], italic: true, text: true },
  { family: "Familjen Grotesk", axes: "ital,wght@0,400..700;1,400..700", kind: "sans", character: "tight Scandinavian grotesque with a little quirk", weights: [500, 700], italic: true, text: true },
  { family: "Bricolage Grotesque", axes: "opsz,wght@12..96,200..800", kind: "display", character: "characterful grotesque, handmade feel at large sizes", weights: [600, 800] },
  { family: "Space Grotesk", axes: "wght@300..700", kind: "sans", character: "technical, slightly odd letterforms", weights: [500, 700], text: true },
  { family: "Sora", axes: "wght@100..800", kind: "sans", character: "wide and futuristic, calm at light weights", weights: [500, 800], text: true },
  { family: "Syne", axes: "wght@400..800", kind: "display", character: "wide art-gallery grotesque, dramatic when heavy", weights: [600, 800] },
  { family: "Unbounded", axes: "wght@200..900", kind: "display", character: "very wide and rounded, loud, needs short headlines", weights: [500, 800] },
  { family: "Archivo", axes: "ital,wdth,wght@0,62..125,100..900;1,62..125,100..900", kind: "sans", character: "newspaper grotesque, solid and direct", weights: [600, 900], italic: true, text: true },
  { family: "Barlow Condensed", axes: "wght@400;500;600;700;800", kind: "display", character: "condensed and athletic, suits sport and training", weights: [600, 800] },
  { family: "Oswald", axes: "wght@200..700", kind: "display", character: "condensed poster headline", weights: [500, 700] },
  { family: "Bebas Neue", axes: "", kind: "display", character: "tall all-capitals poster face, capitals only", weights: [400, 400] },
  { family: "Anton", axes: "", kind: "display", character: "heavy condensed poster face, very loud", weights: [400, 400] },
  { family: "Fredoka", axes: "wdth,wght@75..125,300..700", kind: "display", character: "bubbly and round, suits games and children", weights: [500, 700] },
  { family: "Baloo 2", axes: "wght@400..800", kind: "display", character: "chunky and cheerful", weights: [600, 800] },
  { family: "Fraunces", axes: "ital,opsz,wght@0,9..144,100..900;1,9..144,100..900", kind: "serif", character: "soft old-style serif, warm and crafted", weights: [400, 700], italic: true },
  { family: "Instrument Serif", axes: "ital@0;1", kind: "serif", character: "slim editorial serif, elegant at very large sizes", weights: [400, 400], italic: true },
  { family: "Playfair Display", axes: "ital,wght@0,400..900;1,400..900", kind: "serif", character: "high-contrast fashion serif", weights: [500, 800], italic: true },
  { family: "DM Serif Display", axes: "ital@0;1", kind: "serif", character: "sturdy display serif, confident and classic", weights: [400, 400], italic: true },
  { family: "Newsreader", axes: "ital,opsz,wght@0,6..72,200..800;1,6..72,200..800", kind: "serif", character: "bookish and calm, suits reading and journals", weights: [400, 600], italic: true, text: true },
  { family: "JetBrains Mono", axes: "ital,wght@0,100..800;1,100..800", kind: "mono", character: "developer tools, terminals, exact figures", weights: [500, 800], italic: true, text: true },
  { family: "Chakra Petch", axes: "wght@400;500;600;700", kind: "display", character: "cut corners, sci-fi and gaming", weights: [600, 700] },
  { family: "Orbitron", axes: "wght@400..900", kind: "display", character: "space-age display, arcade and synth", weights: [500, 800] },
  { family: "Righteous", axes: "", kind: "display", character: "1970s rounded deco", weights: [400, 400] },
  { family: "Shrikhand", axes: "", kind: "display", character: "fat italic script, vintage signs", weights: [400, 400] },
  { family: "Alfa Slab One", axes: "", kind: "display", character: "heavy slab, letterpress posters", weights: [400, 400] },
];

export const DEFAULT_DISPLAY_FONT = "Bricolage Grotesque";
export const DEFAULT_TEXT_FONT = "Inter";

const SCRIPT_FONTS: Record<string, string> = {
  "Noto Sans": "wght@100..900",
  "Noto Sans JP": "wght@100..900",
  "Noto Sans KR": "wght@100..900",
  "Noto Sans SC": "wght@100..900",
  "Noto Sans TC": "wght@100..900",
  "Noto Sans HK": "wght@100..900",
  "Noto Sans Arabic": "wght@100..900",
  "Noto Nastaliq Urdu": "wght@400..700",
  "Noto Sans Hebrew": "wght@100..900",
  "Noto Sans Devanagari": "wght@100..900",
  "Noto Sans Bengali": "wght@100..900",
  "Noto Sans Tamil": "wght@100..900",
  "Noto Sans Telugu": "wght@100..900",
  "Noto Sans Kannada": "wght@100..900",
  "Noto Sans Malayalam": "wght@100..900",
  "Noto Sans Gujarati": "wght@100..900",
  "Noto Sans Gurmukhi": "wght@100..900",
  "Noto Sans Oriya": "wght@100..900",
  "Noto Sans Thai": "wght@100..900",
  "Noto Sans Armenian": "wght@100..900",
  "Noto Sans Georgian": "wght@100..900",
  "Noto Sans Ethiopic": "wght@100..900",
};

export const findFont = (family: unknown): FontEntry | undefined => {
  if (typeof family !== "string") return undefined;
  const wanted = family.replace(/["'_]/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
  return FONT_LIBRARY.find((font) => font.family.toLowerCase() === wanted);
};

const squash = (value: string): string => value.toLowerCase().replace(/[_\s]+/g, " ");

/** The library fonts that a piece of HTML asks for, in library order. */
export const fontsInHtml = (html: string): string[] => {
  const mentions = (squash(html).match(/font(?:-family\s*:|-\[)[^;}\]]+/g) ?? []).join(" ");
  // Longest names first, so "Inter Tight" does not also count as "Inter".
  const byLength = [...FONT_LIBRARY].sort((a, b) => b.family.length - a.family.length);
  let rest = mentions;
  const found = new Set<string>();
  for (const { family } of byLength) {
    const name = family.toLowerCase();
    if (!rest.includes(name)) continue;
    found.add(family);
    rest = rest.split(name).join(" ");
  }
  return FONT_LIBRARY.filter((font) => found.has(font.family)).map((font) => font.family);
};

/** One stylesheet address for the given families; unknown names are left out. */
export const googleFontsUrl = (families: string[]): string | null => {
  const parts = [...new Set(families)].flatMap((family) => {
    const axes = findFont(family)?.axes ?? SCRIPT_FONTS[family];
    if (axes === undefined) return [];
    return [`family=${family.replace(/ /g, "+")}${axes ? `:${axes}` : ""}`];
  });
  return parts.length > 0 ? `https://fonts.googleapis.com/css2?${parts.join("&")}&display=swap` : null;
};
