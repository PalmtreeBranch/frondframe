/** Art direction for each style name offered in the interface. */

export const AUTO_STYLE = "Auto / AI Choice";

export type DesignStyle = {
  name: string;
  /** What the person reads next to the name. */
  summary: string;
  /** What the model reads. */
  direction: string;
  fonts: string[];
};

export const DESIGN_STYLES: readonly DesignStyle[] = [
  {
    name: "Modern Minimalist",
    summary: "One color, plenty of space",
    direction:
      "Restraint is the idea. One quiet background color per screen, one accent used once, no decoration that does not earn its place. Medium weights, tight tracking, generous margins. Interest comes from scale and cropping, not from effects.",
    fonts: ["Inter Tight", "Familjen Grotesk", "Manrope"],
  },
  {
    name: "Editorial",
    summary: "Magazine type and calm layouts",
    direction:
      "Set it like a magazine cover. A serif headline at a very large size with one italic word, plain sans for the second line, warm paper or deep ink backgrounds, thin rules, left alignment. No shadows on type, no gradients.",
    fonts: ["Instrument Serif", "Fraunces", "Newsreader"],
  },
  {
    name: "Clean Corporate",
    summary: "Clear, trustworthy, structured",
    direction:
      "Trust through order. White or very light tinted backgrounds alternating with one deep brand color, a neutral sans at semibold, left-aligned text on a strict margin, one simple geometric shape as the recurring element. Nothing playful, nothing glossy.",
    fonts: ["Inter", "Plus Jakarta Sans", "DM Sans"],
  },
  {
    name: "Dark & Elegant",
    summary: "Near-black with one precise accent",
    direction:
      "Near-black backgrounds with a slight hue from the app, never flat gray. Off-white type at medium weight, one precise accent, a silver device so the hardware separates from the background, and a single soft light behind the device at most.",
    fonts: ["Inter Tight", "Sora", "Instrument Serif"],
  },
  {
    name: "Playful & 3D",
    summary: "Rounded, bright, full of depth",
    direction:
      "Rounded heavy type, two or three saturated colors that belong together, big simple solids (spheres, pills, arches) with soft shading so they read as objects, small rotations. Cheerful, never childish unless the app is for children.",
    fonts: ["Fredoka", "Baloo 2", "Rubik"],
  },
  {
    name: "Neo-Brutalism",
    summary: "Hard edges and loud color",
    direction:
      "Flat saturated color blocks, 8 to 12px solid black outlines, hard offset shadows without blur, square or barely rounded corners, very heavy type. Two loud colors plus black and white. No gradients, no soft shadows, no transparency.",
    fonts: ["Archivo", "Bricolage Grotesque", "Space Grotesk"],
  },
  {
    name: "Glassmorphism",
    summary: "Frosted panels over color",
    direction:
      "A rich two-color background with large soft shapes, and at most one or two frosted panels (white at 12 to 20% opacity, 1 to 2px white border at 30%). Type stays solid and high contrast; never set text on a busy part of the background.",
    fonts: ["Outfit", "Manrope", "DM Sans"],
  },
  {
    name: "Retro / Vintage",
    summary: "Sun-faded color and poster type",
    direction:
      "Pick one decade and stay in it: 1970s stripes and arches in mustard, rust, cream and teal, or a letterpress poster in two inks. Thick curves or slabs for the headline, flat color, concentric stripes as the recurring element. No modern gradients or glass.",
    fonts: ["Righteous", "Shrikhand", "Alfa Slab One"],
  },
  {
    name: "Cyberpunk / Neon",
    summary: "Dark, electric, high energy",
    direction:
      "Black with a violet or blue cast, two electric colors (for example cyan and magenta), thin glowing lines, a perspective grid or scan lines kept faint. Technical type. Glow belongs on lines and shapes, never behind body text.",
    fonts: ["Chakra Petch", "Orbitron", "Space Grotesk"],
  },
];

export const STYLE_NAMES: readonly string[] = [AUTO_STYLE, ...DESIGN_STYLES.map((style) => style.name)];

export const findStyle = (name: string | null | undefined): DesignStyle | undefined =>
  DESIGN_STYLES.find((style) => style.name === name);

/** Three directions that make variations of a set really differ. */
export const VARIATIONS: ReadonlyArray<{ name: string; direction: string }> = [
  {
    name: "Clear",
    direction:
      "The clearest version. The product leads, the background is quiet, the headline is easy to read at a glance. Light or mid-tone backgrounds unless the app itself is dark.",
  },
  {
    name: "Bold",
    direction:
      "The loudest version. Type leads: very large headlines, strong contrast between neighboring screens, saturated or very dark backgrounds taken from the app's own colors. Use the statement layout at least once.",
  },
  {
    name: "Expressive",
    direction:
      "The most illustrated version. Large shapes run from one screen into the next, devices may tilt, and a real part of the interface is lifted out where it helps. Choose a typeface with a strong character.",
  },
];
