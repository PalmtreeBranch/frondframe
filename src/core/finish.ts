import { renderBackdrop } from "./compose.ts";
import { DEVICE_FRAME_ATTR, buildCrop, buildDeviceFrame, type CropRegion, type FrameTone } from "./devices.ts";
import {
  createElement,
  encodeAttribute,
  find,
  findAll,
  formatStyle,
  getAttr,
  isElement,
  mapElements,
  mergeStyle,
  parseHtml,
  parseStyle,
  removeAttr,
  serializeHtml,
  setAttr,
  textContent,
  walk,
  type HtmlElement,
  type HtmlNode,
} from "./html.ts";
import { type ScreenLayout } from "./layout.ts";
import { type DesignOptions, type SetPlan } from "./plan.ts";
import { type DeviceType } from "./sizes.ts";

/**
 * Makes model output safe and exact: removes anything that is not design,
 * fixes the canvas, and fills the slots with real hardware and real pixels.
 */

export type ScreenContext = {
  device: DeviceType;
  canvasWidth: number;
  canvasHeight: number;
  imageUrl: string;
  imageAspect?: number | null;
  options?: DesignOptions;
  /** Present for new screens: positions come from here, not from the model. */
  layout?: ScreenLayout;
  plan?: SetPlan;
  index?: number;
};

export type FinishResult = {
  html: string;
  /** Problems that make the screen unusable; use the composed version instead. */
  fatal: string[];
};

/** Removed together with everything inside them. */
const DROPPED_TAGS = new Set([
  "script", "style", "link", "meta", "base", "title", "head", "iframe", "frame", "frameset", "object", "embed", "applet",
  "form", "input", "textarea", "select", "option", "video", "audio", "source", "track", "canvas", "template", "noscript",
  "foreignobject", "image", "animate", "animatetransform", "animatemotion", "set", "xmp", "plaintext", "math", "slot",
]);

/** Kept. Any other tag is replaced by its content. */
const ALLOWED_TAGS = new Set([
  "div", "section", "article", "aside", "header", "footer", "main", "nav", "figure", "figcaption", "hgroup",
  "h1", "h2", "h3", "h4", "h5", "h6", "p", "blockquote", "pre", "ul", "ol", "li", "dl", "dt", "dd", "hr", "br", "wbr",
  "span", "strong", "b", "em", "i", "u", "s", "small", "sub", "sup", "mark", "q", "cite", "code", "kbd", "time", "abbr",
  "label", "button", "a", "img", "table", "thead", "tbody", "tr", "td", "th",
  "svg", "g", "defs", "symbol", "use", "path", "circle", "ellipse", "rect", "line", "polyline", "polygon", "text", "tspan",
  "textpath", "lineargradient", "radialgradient", "stop", "clippath", "mask", "pattern", "marker", "filter", "feblend",
  "fecolormatrix", "fecomponenttransfer", "fecomposite", "fedropshadow", "feflood", "fefunca", "fefuncb", "fefuncg",
  "fefuncr", "fegaussianblur", "femerge", "femergenode", "femorphology", "feoffset", "feturbulence", "fedisplacementmap",
  "ff-device", "ff-crop", "ff-backdrop",
]);

const SAFE_FRAGMENT = /^#[A-Za-z0-9_.:-]+$/;
const SAFE_DATA_IMAGE = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml)[;,]/i;
const isSafeUrlTarget = (raw: string): boolean => {
  const trimmed = raw.trim().replace(/^(['"])([\s\S]*)\1$/, "$2").trim();
  return SAFE_FRAGMENT.test(trimmed) || SAFE_DATA_IMAGE.test(trimmed);
};

/** Strips CSS comments and decodes CSS backslash escapes so obfuscated functions cannot bypass checks. */
const decodeCss = (value: string): string =>
  value
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\\([0-9a-fA-F]{1,6})[\t\r\n\f ]?|\\([^\r\n\f])/g, (_, hex: string | undefined, char: string | undefined) => {
      if (hex) {
        const code = Number.parseInt(hex, 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "\ufffd";
      }
      return char ?? "";
    });

/** Extracts balanced (...) arguments starting at the opening parenthesis index. */
const readParens = (text: string, openIndex: number): { body: string; end: number } => {
  let depth = 1;
  let quote = "";
  for (let i = openIndex + 1; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < text.length) i += 1;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth += 1;
    else if (ch === ")") {
      depth -= 1;
      if (depth === 0) return { body: text.slice(openIndex + 1, i), end: i };
    }
  }
  return { body: text.slice(openIndex + 1), end: text.length };
};

const splitTopLevelCommas = (text: string): string[] => {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (quote) {
      if (ch === "\\" && i + 1 < text.length) i += 1;
      else if (ch === quote) quote = "";
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "(") depth += 1;
    else if (ch === ")") depth = Math.max(0, depth - 1);
    else if (ch === "," && depth === 0) {
      parts.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  parts.push(text.slice(start).trim());
  return parts;
};

const hasUnsafeUrl = (value: string): boolean => {
  const decoded = decodeCss(value);
  if (/@import|expression\s*\(|javascript:|behavior\s*:|-moz-binding\s*:/i.test(decoded)) return true;
  const funcPattern = /(?:^|[^A-Za-z0-9_])((?:url|image|image-set|-webkit-image-set|src))\s*\(/gi;
  for (const match of decoded.matchAll(funcPattern)) {
    const name = match[1]!.toLowerCase();
    const openIndex = match.index + match[0].length - 1;
    const { body } = readParens(decoded, openIndex);
    if (name === "url" || name === "src") {
      if (!isSafeUrlTarget(body)) return true;
      continue;
    }
    // image() and image-set() accept multiple comma-separated candidates; every candidate must be safe.
    const candidates = splitTopLevelCommas(body);
    if (candidates.length === 0 || candidates.every((part) => !part)) return true;
    for (const candidate of candidates) {
      if (!candidate) continue;
      // Reject bare/quoted strings unless they are safe data:image or #fragment targets.
      const lead = candidate.trim();
      if (/^['"]/.test(lead)) {
        const quote = lead[0]!;
        let close = 1;
        while (close < lead.length && lead[close] !== quote) {
          if (lead[close] === "\\") close += 1;
          close += 1;
        }
        if (!isSafeUrlTarget(lead.slice(0, close + 1))) return true;
        continue;
      }
      if (/^(?:url|src)\s*\(/i.test(lead)) {
        if (hasUnsafeUrl(lead)) return true;
        continue;
      }
      if (/^data:/i.test(lead)) {
        const token = lead.split(/\s+/)[0]!;
        if (!isSafeUrlTarget(token)) return true;
        continue;
      }
      if (/^https?:|^\/\/|^ftp:|^file:/i.test(lead)) return true;
      if (hasUnsafeUrl(lead)) return true;
    }
  }
  return false;
};

const cleanElement = (element: HtmlElement): HtmlElement => {
  const attrs = element.attrs.flatMap(([name, value]): Array<[string, string]> => {
    const lower = name.toLowerCase();
    if (lower.startsWith("on") || ["srcdoc", "srcset", "ping", "action", "formaction", "target", "background"].includes(lower)) return [];
    if (lower === "href" || lower === "xlink:href") return value.trim().startsWith("#") ? [[name, value]] : [];
    if (lower === "src") return isSafeUrlTarget(value) ? [[name, value]] : [];
    if (lower === "style") {
      const style = formatStyle(parseStyle(value).filter(([, entry]) => !hasUnsafeUrl(entry)));
      return style ? [[name, style]] : [];
    }
    if (lower === "class") {
      const classes = value.split(/\s+/).filter((token) => token && !hasUnsafeUrl(token)).join(" ");
      return classes ? [[name, classes]] : [];
    }
    if (hasUnsafeUrl(value)) return [];
    return [[name, value]];
  });
  return { ...element, attrs };
};

/** Drops scripts, external requests and event handlers, and keeps everything that is only design. */
export const sanitizeNodes = (nodes: HtmlNode[]): HtmlNode[] =>
  mapElements(nodes, (element) => {
    if (DROPPED_TAGS.has(element.tag)) return null;
    if (!ALLOWED_TAGS.has(element.tag)) return sanitizeNodes(element.children);
    const cleaned = cleanElement(element);
    return [{ ...cleaned, children: sanitizeNodes(element.children) }];
  });

/** Removes code fences and chatter around the fragment. Safe on partial output. */
export const extractFragment = (raw: string): string => {
  let text = raw.replace(/^\uFEFF/, "").trim();
  const fence = /```(?:html|HTML|xml)?\s*\n?/.exec(text);
  if (fence && fence.index < Math.max(400, text.indexOf("<div"))) text = text.slice(fence.index + fence[0].length);
  const closing = text.lastIndexOf("```");
  if (closing > 0) text = text.slice(0, closing);
  const start = text.search(/<(?:div|section|main|body|html)\b/i);
  return start > 0 ? text.slice(start) : text;
};

/** Like extractFragment, for an answer that may start with any element. */
const extractElement = (raw: string): string => {
  const fence = /```(?:html|HTML|xml)?\s*\n([\s\S]*?)```/.exec(raw);
  const text = (fence?.[1] ?? raw).trim();
  const start = text.search(/<[a-z]/i);
  return start > 0 ? text.slice(start) : text;
};

const numberAttr = (element: HtmlElement, name: string): number | null => {
  const parsed = Number.parseFloat(getAttr(element, name) ?? "");
  return Number.isFinite(parsed) ? parsed : null;
};

/** Attributes that stay on a slot when it is filled in or folded back. */
const carriedAttrs = (element: HtmlElement): string =>
  element.attrs
    .filter(([name]) => /^data-ff-(?:node-id|role|locked)$/i.test(name))
    .map(([name, value]) => `${name}="${encodeAttribute(value)}"`)
    .join(" ");

const FRAME_OWN_STYLE = new Set([
  "position", "flex", "width", "max-width", "aspect-ratio", "left", "top", "right", "bottom", "z-index", "transform",
  "height", "overflow", "border-radius", "margin", "margin-left", "margin-right", "inset",
]);
/** Written by the editor when someone drags, turns or scales a device. */
const EDITOR_STYLE = new Set(["translate", "rotate", "scale", "transform-origin"]);

/** Styles an editor or a model added on top of the ones this file writes. */
const extraStyle = (style: string | undefined, keepEditorStyle: boolean, also: string[] = []): string =>
  formatStyle(
    parseStyle(style ?? "").filter(
      ([property]) =>
        !FRAME_OWN_STYLE.has(property) && !also.includes(property) && (keepEditorStyle || !EDITOR_STYLE.has(property))
    )
  );

const placement = (left: number | null, top: number | null, rotate: number | null, zIndex: number): string[] => [
  ...(left !== null && top !== null
    ? ["position:absolute", `left:${Math.round(left)}px`, `top:${Math.round(top)}px`, `z-index:${zIndex}`]
    : []),
  ...(rotate ? [`transform:rotate(${Number(rotate.toFixed(2))}deg)`] : []),
];

const fillDevice = (slot: HtmlElement, context: ScreenContext): HtmlNode[] => {
  const planned = context.layout?.device;
  const W = context.canvasWidth;
  const wanted = planned?.width ?? numberAttr(slot, "width") ?? W * 0.84;
  const width = Math.min(W * 1.4, Math.max(W * 0.3, wanted));
  const rotate = Math.max(-30, Math.min(30, planned?.rotate ?? numberAttr(slot, "rotate") ?? 0));
  const tone: FrameTone = getAttr(slot, "tone") === "silver" ? "silver" : "black";
  const shadow = !context.options?.noShadows && getAttr(slot, "shadow") !== "off";
  const glass = getAttr(slot, "glass") === "on";
  return parseHtml(
    buildDeviceFrame({
      device: context.device,
      width,
      imageUrl: context.imageUrl,
      imageAspect: context.imageAspect,
      tone,
      shadow,
      glass,
      extraAttrs: carriedAttrs(slot),
      extraStyle: [
        ...placement(planned?.left ?? numberAttr(slot, "left"), planned?.top ?? numberAttr(slot, "top"), rotate, 10),
        // In the flow of an older document the frame is centered, as it always was.
        ...(planned || getAttr(slot, "left") ? [] : ["margin-left:auto", "margin-right:auto"]),
        extraStyle(getAttr(slot, "style"), !planned),
      ]
        .filter(Boolean)
        .join(";"),
    })
  );
};

const DEFAULT_IMAGE_ASPECT: Record<DeviceType, number> = {
  iphone: 1206 / 2622,
  android: 1080 / 2400,
  ipad: 0.75,
  "android-tablet": 0.625,
};

const fillCrop = (slot: HtmlElement, context: ScreenContext): HtmlNode[] => {
  const planned = context.layout?.crop;
  const region: CropRegion = planned ?? {
    x: numberAttr(slot, "x") ?? 5,
    y: numberAttr(slot, "y") ?? 30,
    width: numberAttr(slot, "w") ?? 90,
    height: numberAttr(slot, "h") ?? 18,
  };
  const width = planned?.cardWidth ?? numberAttr(slot, "width") ?? context.canvasWidth * 0.86;
  const ownShadow = /box-shadow/.test(getAttr(slot, "style") ?? "");
  return parseHtml(
    buildCrop({
      region,
      width: Math.min(context.canvasWidth * 1.2, Math.max(context.canvasWidth * 0.2, width)),
      imageUrl: context.imageUrl,
      imageAspect: context.imageAspect || DEFAULT_IMAGE_ASPECT[context.device],
      radius: planned?.radius ?? numberAttr(slot, "radius") ?? context.canvasWidth * 0.04,
      shadow: !context.options?.noShadows && !ownShadow,
      extraAttrs: [ownShadow ? 'data-ff-shadow="own"' : "", carriedAttrs(slot)].filter(Boolean).join(" "),
      extraStyle: [
        ...placement(
          planned?.left ?? numberAttr(slot, "left"),
          planned?.top ?? numberAttr(slot, "top"),
          planned ? null : numberAttr(slot, "rotate"),
          30
        ),
        extraStyle(getAttr(slot, "style"), !planned),
      ]
        .filter(Boolean)
        .join(";"),
    })
  );
};

/** Moves slots out of wrappers, so canvas coordinates mean the same thing everywhere. */
const hoist = (root: HtmlElement, test: (element: HtmlElement) => boolean): void => {
  root.children = root.children.flatMap((child): HtmlNode[] => {
    if (!isElement(child) || test(child)) return [child];
    const lifted = findAll(child.children, test);
    if (lifted.length === 0) return [child];
    const [rest] = mapElements([child], (element) => (test(element) ? null : undefined));
    const empty =
      rest && isElement(rest) && !textContent([rest]).trim() && !find(rest.children, () => true) && !getAttr(rest, "style") && !/\bbg-|\bborder|\bshadow/.test(getAttr(rest, "class") ?? "");
    return [...(rest && !empty ? [rest] : []), ...lifted];
  });
};

const isTextbox = (element: HtmlElement) => getAttr(element, "data-ff-textbox") !== undefined;

const findRoot = (nodes: HtmlNode[]): HtmlElement | null => {
  const elements = nodes.filter(isElement);
  if (elements.length === 0) return null;
  if (elements.length === 1) return elements[0]!;
  const biggest = elements.reduce((best, element) =>
    serializeHtml(element.children).length > serializeHtml(best.children).length ? element : best
  );
  // Siblings next to the canvas are usually layers the model forgot to nest.
  return { ...biggest, children: [...biggest.children, ...elements.filter((element) => element !== biggest)] };
};

const fixCanvas = (root: HtmlElement, width: number, height: number): void => {
  setAttr(
    root,
    "style",
    mergeStyle(getAttr(root, "style"), {
      position: "relative",
      overflow: "hidden",
      width: `${width}px`,
      height: `${height}px`,
      "min-width": null,
      "max-width": "none",
      "min-height": null,
      "max-height": null,
      margin: "0",
      border: "0",
      "border-radius": "0",
      "box-sizing": "border-box",
    })
  );
  setAttr(root, "data-ff-canvas", `${width}x${height}`);
};

const orderBackdropFirst = (root: HtmlElement, backdrop: string): void => {
  const rest = mapElements(root.children, (element) => (element.tag === "ff-backdrop" ? null : undefined));
  root.children = backdrop ? [...parseHtml(backdrop), ...rest] : rest;
};

/**
 * Finishes a new screen. Works on partial output too, so it can run on every
 * chunk of a stream; `fatal` only means something once the stream has ended.
 */
export const finishScreen = (raw: string, context: ScreenContext): FinishResult => {
  const { layout, plan, options = {} } = context;
  const root = findRoot(sanitizeNodes(parseHtml(extractFragment(raw))));
  if (!root) return { html: "", fatal: ["empty"] };

  const fatal: string[] = [];
  if (layout) {
    hoist(root, (element) => element.tag === "ff-device" || element.tag === "ff-crop" || element.tag === "ff-backdrop" || isTextbox(element));
  }

  let devices = 0;
  let crops = 0;
  const cropLimit = options.noBadges || options.avoidCovering ? 0 : layout ? (layout.crop ? 1 : 0) : 3;
  root.children = mapElements(root.children, (element) => {
    if (element.tag === "ff-device") {
      devices += 1;
      return devices === 1 ? fillDevice(element, context) : null;
    }
    if (element.tag === "ff-crop") {
      crops += 1;
      return crops <= cropLimit ? fillCrop(element, context) : null;
    }
    // A picture the model added itself has no source to show.
    if (element.tag === "img") return null;
    return undefined;
  });
  if (devices === 0) fatal.push("device_missing");

  if (layout?.text) {
    const boxes = findAll(root.children, isTextbox);
    const [box, ...others] = boxes;
    others.forEach((extra) => removeAttr(extra, "data-ff-textbox"));
    if (box) {
      const { left, top, width, height } = layout.text;
      setAttr(
        box,
        "style",
        mergeStyle(getAttr(box, "style"), {
          position: "absolute",
          left: `${left}px`,
          top: `${top}px`,
          width: `${width}px`,
          height: `${height}px`,
          right: null,
          bottom: null,
          inset: null,
          margin: "0",
          padding: null,
          transform: null,
          "z-index": "20",
        })
      );
      if (!textContent([box]).trim()) fatal.push("text_missing");
    } else if (plan?.screens[context.index ?? 0]?.headline) {
      fatal.push("text_missing");
    }
  }

  orderBackdropFirst(
    root,
    plan && !options.cleanBackground ? renderBackdrop(plan, context.index ?? 0, context.canvasWidth, context.canvasHeight, layout) : ""
  );
  fixCanvas(root, context.canvasWidth, context.canvasHeight);
  return { html: serializeHtml([root]), fatal };
};

// ---------------------------------------------------------------------------
// Editing: hardware is folded into slots before a model sees the document, and
// unfolded afterwards, so an edit can move a device but never redraw it.
// ---------------------------------------------------------------------------

const pixels = (style: string | undefined, property: string): number | null => {
  const value = parseStyle(style ?? "").find(([name]) => name === property)?.[1];
  const match = value ? /^(-?\d+(?:\.\d+)?)px$/.exec(value) : null;
  return match ? Number(match[1]) : null;
};

const degrees = (style: string | undefined): number | null => {
  const value = parseStyle(style ?? "").find(([name]) => name === "transform")?.[1];
  const match = value ? /^rotate\((-?\d+(?:\.\d+)?)deg\)$/.exec(value) : null;
  return match ? Number(match[1]) : null;
};

const slotAttrs = (element: HtmlElement, values: Record<string, number | string | null>, style: string): Record<string, string> => ({
  ...Object.fromEntries(
    Object.entries(values).flatMap(([name, value]) => (value === null ? [] : [[name, String(value)]]))
  ),
  ...Object.fromEntries(element.attrs.filter(([name]) => /^data-ff-(?:node-id|role|locked)$/i.test(name))),
  ...(style ? { style } : {}),
});

export type FoldedScreen = { html: string; imageUrl: string | null; backdrop: string };

/** Replaces frames, crops and the backdrop with short slots. */
export const foldScreen = (html: string): FoldedScreen => {
  let imageUrl: string | null = null;
  let backdrop = "";
  const remember = (element: HtmlElement) => {
    const image = find([element], (candidate) => candidate.tag === "img");
    imageUrl ??= (image && getAttr(image, "src")) || null;
  };

  const nodes = mapElements(parseHtml(html), (element) => {
    const style = getAttr(element, "style");
    if (getAttr(element, DEVICE_FRAME_ATTR)) {
      remember(element);
      const classWidth = /\bmax-w-\[(\d+(?:\.\d+)?)px\]/.exec(getAttr(element, "class") ?? "")?.[1];
      const positioned = parseStyle(style ?? "").some(([name, value]) => name === "position" && value === "absolute");
      return [
        createElement(
          "ff-device",
          slotAttrs(
            element,
            {
              width: pixels(style, "width") ?? (classWidth ? Number(classWidth) : null),
              left: positioned ? pixels(style, "left") : null,
              top: positioned ? pixels(style, "top") : null,
              rotate: degrees(style),
              tone: getAttr(element, "data-ff-tone") ?? null,
              shadow: getAttr(element, "data-ff-shadow") === "off" ? "off" : null,
              glass: getAttr(element, "data-ff-glass") === "on" ? "on" : null,
            },
            extraStyle(style, true)
          )
        ),
      ];
    }
    const crop = getAttr(element, "data-ff-crop");
    if (crop) {
      remember(element);
      const [x, y, w, h] = crop.split(",").map(Number);
      const radius = parseStyle(style ?? "").find(([name]) => name === "border-radius")?.[1];
      return [
        createElement(
          "ff-crop",
          slotAttrs(
            element,
            {
              x: x ?? null, y: y ?? null, w: w ?? null, h: h ?? null,
              width: pixels(style, "width"),
              left: pixels(style, "left"),
              top: pixels(style, "top"),
              rotate: degrees(style),
              radius: radius ? Number.parseFloat(radius) : null,
            },
            extraStyle(style, true, getAttr(element, "data-ff-shadow") === "own" ? [] : ["box-shadow"])
          )
        ),
      ];
    }
    if (getAttr(element, "data-ff-backdrop") !== undefined) {
      backdrop = serializeHtml([element]);
      return [createElement("ff-backdrop")];
    }
    return undefined;
  });

  return { html: serializeHtml(nodes), imageUrl, backdrop };
};

/** Finishes an edited screen, using the original for everything that was folded away. */
export const finishEdit = (raw: string, originalHtml: string, context: Omit<ScreenContext, "layout" | "plan">): FinishResult => {
  const folded = foldScreen(originalHtml);
  const root = findRoot(sanitizeNodes(parseHtml(extractFragment(raw))));
  if (!root) return { html: "", fatal: ["empty"] };

  const imageUrl = context.imageUrl || folded.imageUrl || "";
  const screen: ScreenContext = { ...context, imageUrl };
  const hadDevice = folded.html.includes("<ff-device");
  let devices = 0;
  root.children = mapElements(root.children, (element) => {
    if (element.tag === "ff-device") {
      devices += 1;
      return devices === 1 ? fillDevice(element, screen) : null;
    }
    if (element.tag === "ff-crop") return fillCrop(element, screen);
    if (element.tag === "ff-backdrop") return parseHtml(folded.backdrop);
    if (element.tag === "img") {
      // Older documents hold the screenshot in a frame the model drew itself.
      if (hadDevice || !imageUrl) return null;
      const image = { ...element, attrs: [...element.attrs] };
      setAttr(image, "src", imageUrl);
      return [image];
    }
    return undefined;
  });
  fixCanvas(root, context.canvasWidth, context.canvasHeight);

  const fatal = hadDevice && devices === 0 ? ["device_missing"] : [];
  return { html: serializeHtml([root]), fatal };
};

const NODE_ID = "data-ff-node-id";

/** The folded HTML of one element, to send along when only that element should change. */
export const readElement = (html: string, nodeId: string): string | null => {
  const element = find(parseHtml(foldScreen(html).html), (candidate) => getAttr(candidate, NODE_ID) === nodeId);
  return element ? serializeHtml([element]) : null;
};

/** Finishes an edit of one element and puts it back where it was. Everything around it stays untouched. */
export const finishElementEdit = (
  raw: string,
  originalHtml: string,
  nodeId: string,
  context: Omit<ScreenContext, "layout" | "plan">
): FinishResult => {
  const answer = sanitizeNodes(parseHtml(extractElement(raw)));
  // Some models return the whole picture although they were asked for one element.
  const whole = find(answer, (element) => getAttr(element, "data-ff-canvas") !== undefined);
  if (whole) return finishEdit(serializeHtml([whole]), originalHtml, context);

  const folded = foldScreen(originalHtml);
  const before = find(parseHtml(folded.html), (element) => getAttr(element, NODE_ID) === nodeId);
  const after = find(answer, (element) => getAttr(element, NODE_ID) === nodeId) ?? answer.find(isElement);
  if (!before || !after) return { html: "", fatal: ["element_missing"] };

  const isSlot = before.tag === "ff-device" || before.tag === "ff-crop";
  if (isSlot && after.tag !== before.tag) return { html: "", fatal: ["device_missing"] };
  setAttr(after, NODE_ID, nodeId);
  // An element that is positioned by its style must not lose that to a rewrite.
  const placed = parseStyle(getAttr(before, "style") ?? "").filter(([property]) => /^(position|left|top|right|bottom|inset|z-index)$/.test(property));
  const now = parseStyle(getAttr(after, "style") ?? "").map(([property]) => property);
  if (placed.length > 0 && !now.includes("position")) {
    setAttr(after, "style", formatStyle([...placed.filter(([property]) => !now.includes(property)), ...parseStyle(getAttr(after, "style") ?? "")]));
  }

  const nodes = mapElements(parseHtml(folded.html), (element) => (getAttr(element, NODE_ID) === nodeId ? [after] : undefined));
  return finishEdit(serializeHtml(nodes), originalHtml, context);
};

/** Points every picture in a screen at another screenshot. */
export const replaceScreenshot = (html: string, imageUrl: string): string => {
  const nodes = parseHtml(html);
  walk(nodes, (element) => {
    if (element.tag === "img") setAttr(element, "src", imageUrl);
  });
  return serializeHtml(nodes);
};
