/** Enough SVG path geometry to know which part of a picture a shape covers. */

export type Point = readonly [number, number];

const CURVE_STEPS = 12;

const arcPoints = (from: Point, rx: number, ry: number, turn: number, large: boolean, sweep: boolean, to: Point): Point[] => {
  if (rx === 0 || ry === 0 || (from[0] === to[0] && from[1] === to[1])) return [to];
  // Endpoint to center form, as in the SVG specification.
  const phi = (turn * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (from[0] - to[0]) / 2;
  const dy = (from[1] - to[1]) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  let a = Math.abs(rx);
  let b = Math.abs(ry);
  const stretch = (x1 * x1) / (a * a) + (y1 * y1) / (b * b);
  if (stretch > 1) {
    a *= Math.sqrt(stretch);
    b *= Math.sqrt(stretch);
  }
  const top = Math.max(0, a * a * b * b - a * a * y1 * y1 - b * b * x1 * x1);
  const factor = (large === sweep ? -1 : 1) * Math.sqrt(top / (a * a * y1 * y1 + b * b * x1 * x1));
  const cx1 = (factor * a * y1) / b;
  const cy1 = (-factor * b * x1) / a;
  const cx = cos * cx1 - sin * cy1 + (from[0] + to[0]) / 2;
  const cy = sin * cx1 + cos * cy1 + (from[1] + to[1]) / 2;
  const start = Math.atan2((y1 - cy1) / b, (x1 - cx1) / a);
  let sweepAngle = Math.atan2((-y1 - cy1) / b, (-x1 - cx1) / a) - start;
  if (sweep && sweepAngle < 0) sweepAngle += Math.PI * 2;
  if (!sweep && sweepAngle > 0) sweepAngle -= Math.PI * 2;
  return Array.from({ length: CURVE_STEPS * 2 }, (_, step): Point => {
    const angle = start + (sweepAngle * (step + 1)) / (CURVE_STEPS * 2);
    return [
      cx + a * Math.cos(angle) * cos - b * Math.sin(angle) * sin,
      cy + a * Math.cos(angle) * sin + b * Math.sin(angle) * cos,
    ];
  });
};

const bezier = (...points: Point[]): Point[] =>
  Array.from({ length: CURVE_STEPS }, (_, step): Point => {
    const t = (step + 1) / CURVE_STEPS;
    let level = points;
    while (level.length > 1) {
      level = level.slice(1).map((point, index): Point => [
        level[index]![0] + (point[0] - level[index]![0]) * t,
        level[index]![1] + (point[1] - level[index]![1]) * t,
      ]);
    }
    return level[0]!;
  });

/** The outlines of a path. Curves become short straight pieces. Stops quietly at the first thing it cannot read. */
export const flattenPath = (d: string): Point[][] => {
  const rings: Point[][] = [];
  let ring: Point[] = [];
  let at = 0;
  let here: Point = [0, 0];
  let start: Point = [0, 0];
  let lastControl: Point | null = null;
  let command = "";

  const skip = () => {
    while (at < d.length && /[\s,]/.test(d[at]!)) at += 1;
  };
  const number = (): number => {
    skip();
    const match = /^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/.exec(d.slice(at, at + 40));
    if (!match) return Number.NaN;
    at += match[0].length;
    return Number(match[0]);
  };
  const flag = (): boolean => {
    skip();
    const value = d[at] === "1";
    at += 1;
    return value;
  };
  const go = (points: Point[]) => {
    ring.push(...points);
    here = points.at(-1)!;
  };

  for (let guard = 0; guard < 2000; guard += 1) {
    skip();
    if (at >= d.length) break;
    if (/[a-zA-Z]/.test(d[at]!)) {
      command = d[at]!;
      at += 1;
    } else if (command === "M") command = "L";
    else if (command === "m") command = "l";
    else if (command === "Z" || command === "z" || !command) break;

    const relative = command === command.toLowerCase();
    const base: Point = relative ? here : [0, 0];
    const point = (): Point => [base[0] + number(), base[1] + number()];
    const kind = command.toUpperCase();
    const mirrored = (): Point => (lastControl ? [here[0] * 2 - lastControl[0], here[1] * 2 - lastControl[1]] : here);
    let control: Point | null = null;

    if (kind === "Z") {
      here = start;
      if (ring.length > 0) rings.push(ring);
      ring = [];
      lastControl = null;
      continue;
    }
    if (kind === "M") {
      if (ring.length > 0) rings.push(ring);
      here = point();
      start = here;
      ring = [here];
    } else {
      if (ring.length === 0) ring = [here];
      if (kind === "L") go([point()]);
      else if (kind === "H") go([[base[0] + number(), here[1]]]);
      else if (kind === "V") go([[here[0], base[1] + number()]]);
      else if (kind === "C" || kind === "S") {
        const first = kind === "C" ? point() : mirrored();
        control = point();
        go(bezier(here, first, control, point()));
      } else if (kind === "Q" || kind === "T") {
        control = kind === "Q" ? point() : mirrored();
        go(bezier(here, control, point()));
      } else if (kind === "A") {
        const [rx, ry, turn] = [number(), number(), number()];
        const [large, sweep] = [flag(), flag()];
        go(arcPoints(here, rx, ry, turn, large, sweep, point()));
      } else break;
    }
    if (!Number.isFinite(here[0]) || !Number.isFinite(here[1])) {
      ring = ring.filter(([x, y]) => Number.isFinite(x) && Number.isFinite(y));
      break;
    }
    lastControl = control;
  }
  if (ring.length > 0) rings.push(ring);
  return rings;
};

/** Same rule as an SVG fill: inside when the outlines wind around the point. */
export const isInside = (rings: Point[][], x: number, y: number): boolean => {
  let winding = 0;
  for (const ring of rings) {
    for (let index = 0; index < ring.length; index += 1) {
      const [x1, y1] = ring[index]!;
      const [x2, y2] = ring[(index + 1) % ring.length]!;
      const side = (x2 - x1) * (y - y1) - (x - x1) * (y2 - y1);
      if (y1 <= y && y2 > y && side > 0) winding += 1;
      if (y1 > y && y2 <= y && side < 0) winding -= 1;
    }
  }
  return winding !== 0;
};

/** Distance from a point to the nearest outline. */
export const distanceToPath = (rings: Point[][], x: number, y: number): number => {
  let nearest = Number.POSITIVE_INFINITY;
  for (const ring of rings) {
    for (let index = 1; index < ring.length; index += 1) {
      const [x1, y1] = ring[index - 1]!;
      const [x2, y2] = ring[index]!;
      const length = (x2 - x1) ** 2 + (y2 - y1) ** 2;
      const t = length === 0 ? 0 : Math.min(1, Math.max(0, ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / length));
      nearest = Math.min(nearest, Math.hypot(x - (x1 + t * (x2 - x1)), y - (y1 + t * (y2 - y1))));
    }
  }
  return nearest;
};
