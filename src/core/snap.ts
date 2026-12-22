import { clampRegion, type CropRegion } from "./devices.ts";

/**
 * Moves the edges of a region to the nearest quiet line in the picture, so a
 * lifted piece of interface is never cut through a word or an icon. Models
 * point at the right thing, but rarely at its exact edges.
 */

export type SnappedRegion = CropRegion & {
  /** Corner radius of the card that was found, in percent of the region's width. */
  radius?: number;
  /** Where words and icons stand in and around the region, from and to in percent of the picture's height. */
  lines?: Line[];
  /** True when an edge still runs through something. Do not lift such a region. */
  cuts?: boolean;
};

export type Line = [from: number, to: number];

export type Pixels = {
  data: Uint8Array | Uint8ClampedArray;
  width: number;
  height: number;
  channels: 3 | 4;
};

/** Picture size to use: large enough to see gaps between lines, small enough to be instant. */
export const SNAP_IMAGE_WIDTH = 480;

const toLuma = ({ data, width, height, channels }: Pixels): Uint8Array => {
  const luma = new Uint8Array(width * height);
  for (let index = 0, at = 0; index < luma.length; index += 1, at += channels) {
    luma[index] = (data[at]! * 54 + data[at + 1]! * 183 + data[at + 2]! * 19) >> 8;
  }
  return luma;
};

const STEP = 14;

/** Number of visible changes along one line. Blank lines and plain card edges score low. */
const busyness = (luma: Uint8Array, start: number, stride: number, count: number): number => {
  let changes = 0;
  let previous = luma[start]!;
  for (let index = 1; index < count; index += 1) {
    const value = luma[start + index * stride]!;
    if (Math.abs(value - previous) > STEP) changes += 1;
    previous = value;
  }
  return changes;
};

/**
 * Finds a quiet place for an edge near `target`: no content on the line itself,
 * and some air between it and the content on either side.
 */
const settle = (target: number, reach: number, limit: number, outward: 1 | -1, air: number, cost: (at: number) => number): number => {
  const from = Math.max(0, Math.round(target - reach - air));
  const to = Math.min(limit, Math.round(target + reach + air));
  const costs: number[] = [];
  for (let at = from; at <= to; at += 1) costs.push(at === 0 || at === limit ? 0 : cost(at));
  let best = Math.round(target);
  let bestScore = Number.POSITIVE_INFINITY;
  costs.forEach((value, index) => {
    const at = from + index;
    const distance = at - target;
    if (Math.abs(distance) > reach) return;
    let clear = 0;
    while (clear < air && (costs[index - clear - 1] ?? 0) <= 1 && (costs[index + clear + 1] ?? 0) <= 1) clear += 1;
    const inwards = Math.sign(distance) === -outward;
    const score = value * 3 + (1 - clear / air) * 2 + (Math.abs(distance) / reach) * (inwards ? 3.4 : 2);
    if (score < bestScore) {
      bestScore = score;
      best = at;
    }
  });
  return best;
};

type Edges = { left: number; right: number; top: number; bottom: number };
type Card = Edges & { radius: number; topIsOpen: boolean };
type Rgb = readonly [number, number, number];
type EdgeCandidate = { at: number; distance: number; outside: Rgb };
type Step = { from: number; near: number; to: number; strength: number };

const difference = (a: Rgb, b: Rgb): number => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);

const PROBES = [0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8];

/**
 * Finds the card a region points at, so it can be lifted out exactly, with its
 * own corners. All four sides must be straight edges with the same background
 * outside, and only blank space may lie between them and the region's edges.
 * With `around`, the region may also be a guess that is much too small: then
 * the rest of the card lies between its edges and the region.
 */
const findCard = (pixels: Pixels, luma: Uint8Array, region: Edges, settled: Edges, around = false): Card | null => {
  const { data, width, height, channels } = pixels;
  const color = (x: number, y: number): Rgb => {
    const at = (Math.min(height - 1, Math.max(0, Math.round(y))) * width + Math.min(width - 1, Math.max(0, Math.round(x)))) * channels;
    return [data[at]!, data[at + 1]!, data[at + 2]!];
  };
  const wide = region.right - region.left;
  const high = region.bottom - region.top;

  /** Straight edges on one side. `inward` points from the background into the card. */
  const edges = (side: keyof Edges): EdgeCandidate[] => {
    const vertical = side === "left" || side === "right";
    const inward = side === "left" || side === "top" ? 1 : -1;
    const start = region[side];
    const across = vertical ? wide : high;
    const margin = vertical ? width * (around ? 0.25 : 0.03) : around ? height * 0.06 : width * 0.045;
    const reach = across * (vertical ? 0.25 : 0.45);
    const sample = (along: number, at: number) =>
      vertical ? color(at, region.top + high * along) : color(region.left + wide * along, at);
    const quiet = (at: number): boolean => {
      const line = Math.min((vertical ? width : height) - 1, Math.max(0, Math.round(at)));
      return vertical
        ? busyness(luma, Math.round(region.top + high * 0.1) * width + line, width, Math.max(2, Math.round(high * 0.8))) <= 1
        : busyness(luma, line * width + Math.round(region.left + wide * 0.1), 1, Math.max(2, Math.round(wide * 0.8))) <= 1;
    };
    const place = (step: number) => start + inward * (step - margin);
    /** How strongly the picture changes here, or 0 when it does not change along the whole side. */
    const change = (step: number): number => {
      const at = place(step);
      if (at < 1 || at > (vertical ? width : height) - 2) return 0;
      const changes = PROBES.map((along) => difference(sample(along, at), sample(along, at + 2 * inward))).sort((a, b) => a - b);
      return changes[1]! > 9 ? changes[Math.floor(changes.length / 2)]! : 0;
    };

    /** The same color on both sides of a change, so it is a line and not the end of a surface. */
    const goesOn = (from: number, to: number): boolean => {
      const changes = PROBES.map((along) => difference(sample(along, place(from) - inward), sample(along, place(to) + 4 * inward))).sort((a, b) => a - b);
      return changes[Math.floor(changes.length / 2)]! <= 6;
    };

    const steps: Step[] = [];
    const last = Math.round(margin + reach);
    for (let step = 0; step < last; step += 1) {
      let strength = change(step);
      if (strength === 0) continue;
      let to = step;
      for (let next = change(to + 1); to < last && next > 0; next = change(to + 1)) {
        strength = Math.max(strength, next);
        to += 1;
      }
      const before = steps.at(-1);
      const gap = before ? step - before.to : Number.POSITIVE_INFINITY;
      // A soft shadow is a weaker change right before the edge itself. Where the same surface goes on
      // behind the stronger one, that is only a line in the card, like the frame of a chart.
      const shadow = before && !goesOn(step, to) && (gap <= width * 0.03 ? strength > before.strength * 0.8 : gap <= width * 0.06 && strength > before.strength * 1.6);
      if (before && shadow) steps[steps.length - 1] = { from: before.from, near: step, to, strength };
      else steps.push({ from: step, near: step, to, strength });
      step = to + 1;
    }

    const found = steps.flatMap(({ from, near, to }): EdgeCandidate[] => {
      // A long run is a gradient or a picture, not an edge.
      if (to - from > width * 0.08) return [];
      const edge = place(to + 1);
      const spares = around && (edge - start) * inward < 0;
      for (let line = Math.min(start, edge) + 2; line < Math.max(start, edge) - 2; line += 1) {
        // The lines of the edge and its shadow are allowed to differ.
        if (!spares && Math.abs(line - edge) > to - from + 3 && !quiet(line)) return [];
      }
      // What looks like a shadow can also be the edge of the next card. Then the background lies between the two.
      return [...new Set([from, near])].map((at) => ({ at: edge, distance: Math.abs(edge - start) / across, outside: sample(0.5, place(at) - (around ? 5 : 2) * inward) }));
    });
    return found.sort((a, b) => a.distance - b.distance).slice(0, 6);
  };

  const sides = { left: edges("left"), right: edges("right"), top: edges("top"), bottom: edges("bottom") };
  // A card that runs under a tab bar or off the screen has no edge there: end it in a quiet place.
  const open = (side: "top" | "bottom"): EdgeCandidate[] => {
    const other = sides[side === "top" ? "bottom" : "top"][0];
    return other ? [{ at: settled[side], distance: 0.2, outside: other.outside }] : [];
  };
  const topIsOpen = sides.top.length === 0;
  const openSide = topIsOpen ? "top" : sides.bottom.length === 0 ? "bottom" : null;
  if (openSide) sides[openSide] = open(openSide);
  let card: Edges | null = null;
  let best = Number.POSITIVE_INFINITY;
  let background: Rgb = [0, 0, 0];
  for (const left of sides.left) {
    for (const right of sides.right) {
      for (const top of sides.top) {
        for (const bottom of sides.bottom) {
          const all = [left, right, top, bottom];
          const apart = Math.max(...all.map((edge) => difference(edge.outside, top.outside)));
          const score = all.reduce((sum, edge) => sum + edge.distance, 0) + apart / 200;
          // Separators and lines of text inside the card look like edges, too, but have its own color outside.
          if (apart > (around ? 16 : 34) || score >= best) continue;
          if (right.at - left.at < width * 0.12 || bottom.at - top.at < height * 0.03) continue;
          best = score;
          background = top.outside;
          card = { left: left.at, right: right.at, top: top.at, bottom: bottom.at };
        }
      }
    }
  }
  if (!card) return null;
  // The quiet place was chosen within the region. A card around it is wider, and may have an icon there.
  if (around && openSide && busyness(luma, Math.round(card[openSide]) * width + Math.round(card.left) + 3, 1, Math.round(card.right - card.left) - 6) > 1) return null;

  // From the corner inwards: a circle of radius r starts 0.293 r along each axis.
  const { left, right, top, bottom } = card;
  const limit = Math.min(right - left, bottom - top) * 0.16;
  const inset = (stepX: 1 | -1, x: number): number => {
    const fill = color(x + stepX * 3, (top + bottom) / 2);
    let depth = 0;
    while (depth < limit) {
      const here = color(x + stepX * depth, topIsOpen ? bottom - depth : top + depth);
      if (difference(here, fill) <= difference(here, background)) break;
      depth += 0.5;
    }
    return depth;
  };
  const depth = Math.min(inset(1, left), inset(-1, right));
  // Every edge is a pixel that lies inside the card. Ending in the middle of it leaves no sliver of the background around the card.
  const middle = (edge: number): number => Math.round(edge) + 0.5;
  return { left: middle(left), right: middle(right), top: middle(top), bottom: middle(bottom), radius: depth >= limit ? 0 : depth / 0.293, topIsOpen };
};

const COLUMNS = 16;
/** Gaps smaller than this, in percent of the height, hold no edge. */
const NARROW_GAP = 0.5;

/**
 * The rows with words and icons in and around a region. An enlarged card is
 * larger than the original, so layout.ts has to know where its edges may lie.
 * Looks at one narrow column after the other: a line of words is low in every
 * column it crosses, while a photo, a chart or the side of a card is tall and
 * may lie half under the card.
 */
const findLines = (luma: Uint8Array, width: number, height: number, region: Edges): Line[] => {
  const near = height * 0.14;
  const tallest = height * 0.05;
  const dot = Math.max(2, Math.round(height * 0.003));
  const end = Math.min(height, Math.round(region.bottom + near));
  const taken = new Uint8Array(height);
  for (let column = 0; column < COLUMNS; column += 1) {
    const left = Math.round((column * width) / COLUMNS);
    const count = Math.round(((column + 1) * width) / COLUMNS) - left;
    const hasMarks = (y: number): boolean => busyness(luma, y * width + left, 1, count) > 1;
    for (let y = Math.max(0, Math.round(region.top - near - tallest)); y < end; y += 1) {
      if (!hasMarks(y)) continue;
      let last = y;
      // The dot of an i belongs to its letter.
      for (let next = y + 1; next < height && next - last <= dot; next += 1) if (hasMarks(next)) last = next;
      if (last - y < tallest) taken.fill(1, y, last + 1);
      y = last;
    }
  }

  const lines: Line[] = [];
  for (let y = 0; y < height; y += 1) {
    if (!taken[y]) continue;
    const from = (y / height) * 100;
    while (y < height && taken[y]) y += 1;
    const to = (y / height) * 100;
    const before = lines.at(-1);
    if (before && from - before[1] < NARROW_GAP) before[1] = to;
    else lines.push([from, to]);
  }
  return lines.map(([from, to]) => [Number(from.toFixed(1)), Number(to.toFixed(1))]);
};

export const snapRegion = (pixels: Pixels, region: CropRegion): SnappedRegion => {
  const { width, height } = pixels;
  if (width < 40 || height < 40 || pixels.data.length < width * height * pixels.channels) return clampRegion(region);
  const luma = toLuma(pixels);
  const start = clampRegion(region);
  let left = (start.x / 100) * width;
  let right = ((start.x + start.width) / 100) * width;
  let top = (start.y / 100) * height;
  let bottom = ((start.y + start.height) / 100) * height;
  const percent = (edges: Edges): CropRegion =>
    clampRegion({
      x: (edges.left / width) * 100,
      y: (edges.top / height) * 100,
      width: ((edges.right - edges.left) / width) * 100,
      height: ((edges.bottom - edges.top) / height) * 100,
    });
  const whole = { left, right, top, bottom };

  const rowCost = (y: number) => {
    const from = Math.round(left);
    return busyness(luma, y * width + from, 1, Math.max(2, Math.round(right) - from));
  };
  const columnCost = (x: number) => {
    const from = Math.round(top);
    return busyness(luma, from * width + x, width, Math.max(2, Math.round(bottom) - from));
  };
  const reachY = height * 0.045;
  const reachX = width * 0.06;
  const air = Math.max(3, Math.round(width * 0.026));
  top = settle(top, reachY, height - 1, -1, air, rowCost);
  bottom = settle(bottom, reachY, height - 1, 1, air, rowCost);
  left = settle(left, reachX, width - 1, -1, 3, columnCost);
  right = settle(right, reachX, width - 1, 1, 3, columnCost);
  // Columns were measured over the first guess of the rows; one more pass settles both.
  top = settle(top, reachY * 0.4, height - 1, -1, air, rowCost);
  bottom = settle(bottom, reachY * 0.4, height - 1, 1, air, rowCost);

  /** A section title above a card has no room around it once lifted, so the card goes alone. */
  function cardBelowHeading() {
    const limit = top + (bottom - top) * 0.4;
    let line = Math.round(top);
    while (line < limit && rowCost(line) <= 1) line += 1;
    const words = line;
    while (line < limit && rowCost(line) > 1) line += 1;
    if (line >= limit || line - words > height * 0.04) return null;
    const rest = { left, right, top: line, bottom };
    const found = findCard(pixels, luma, rest, rest);
    return found && !found.topIsOpen && found.bottom - found.top >= (bottom - top) * 0.5 ? found : null;
  }

  /** A word, a chart or a picture goes on across this side: there is something close to the line on both sides of it. */
  const runsThrough = (x: number): boolean => {
    const reach = Math.round(width * 0.025);
    const from = Math.round(top);
    const rows = Array.from({ length: Math.round(bottom) - from }, (_, index) => (from + index) * width);
    const changes = (row: number, at: number): boolean => Math.abs(luma[row + at]! - luma[row + at + 1]!) > STEP;
    // A change in most of the rows is the straight edge of a card, not something in it.
    const content = (first: number): number[] =>
      Array.from({ length: reach }, (_, index) => first + index).filter((at) => at >= 0 && at < width - 1 && rows.filter((row) => changes(row, at)).length < rows.length * 0.6);
    const [before, after] = [content(x - reach), content(x)];
    return rows.filter((row) => before.some((at) => changes(row, at)) && after.some((at) => changes(row, at))).length > 3;
  };

  if (right - left < width * 0.12 || bottom - top < height * 0.03) return { ...start, cuts: true };
  const settled = { left, right, top, bottom };
  const found = findCard(pixels, luma, whole, settled) ?? findCard(pixels, luma, settled, settled);
  const card = found && !found.topIsOpen ? found : (cardBelowHeading() ?? found ?? findCard(pixels, luma, whole, settled, true));
  const lines = findLines(luma, width, height, card ?? settled);
  const around = lines.length > 0 ? { lines } : {};
  if (card) return { ...percent(card), radius: Number(((card.radius / (card.right - card.left)) * 100).toFixed(2)), ...around };
  const crossed =
    [Math.round(top), Math.round(bottom)].some((line) => line > 0 && line < height - 1 && rowCost(line) > 3) || runsThrough(Math.round(left)) || runsThrough(Math.round(right));
  return { ...percent(settled), ...around, ...(crossed ? { cuts: true } : {}) };
};
