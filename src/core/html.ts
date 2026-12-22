/**
 * A very small HTML tree, so the same code can clean, check and rewrite a
 * screen in the browser, on a server and in the command-line tool. It covers
 * the HTML that models write (nested divs, inline SVG), not the whole standard.
 */

export type HtmlText = { kind: "text"; value: string };
export type HtmlElement = {
  kind: "element";
  tag: string;
  /** Names keep their case, because SVG attributes such as viewBox need it. */
  attrs: Array<[string, string]>;
  children: HtmlNode[];
};
export type HtmlNode = HtmlText | HtmlElement;

const VOID_TAGS = new Set([
  "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr",
]);
const RAW_TEXT_TAGS = new Set(["script", "style", "textarea", "title", "noscript"]);

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: "\u00a0",
  ndash: "\u2013", mdash: "\u2014", hellip: "\u2026", middot: "\u00b7", bull: "\u2022",
  lsquo: "\u2018", rsquo: "\u2019", ldquo: "\u201c", rdquo: "\u201d",
  times: "\u00d7", deg: "\u00b0", copy: "\u00a9", reg: "\u00ae", trade: "\u2122",
  euro: "\u20ac", pound: "\u00a3", rarr: "\u2192", larr: "\u2190", check: "\u2713", shy: "\u00ad",
};

export const decodeEntities = (value: string): string =>
  value.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,30}));/g, (match, dec, hex, name) => {
    if (name) return NAMED_ENTITIES[name] ?? match;
    const code = dec ? Number(dec) : Number.parseInt(hex, 16);
    const valid = code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
    return valid ? String.fromCodePoint(code) : match;
  });

export const encodeText = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\u00a0/g, "&nbsp;");

export const encodeAttribute = (value: string): string =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");

const TAG_OPEN = /^<([a-zA-Z][a-zA-Z0-9:-]*)/;
const ATTRIBUTE = /^\s*([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/;

/**
 * Parses a fragment. Unclosed elements are closed at the end, and a tag that
 * is still being streamed is left out, so partial output always parses.
 */
export const parseHtml = (source: string): HtmlNode[] => {
  const root: HtmlElement = { kind: "element", tag: "#root", attrs: [], children: [] };
  const stack: HtmlElement[] = [root];
  const top = () => stack[stack.length - 1]!;
  let index = 0;

  const pushText = (raw: string) => {
    if (raw) top().children.push({ kind: "text", value: decodeEntities(raw) });
  };

  while (index < source.length) {
    const next = source.indexOf("<", index);
    if (next === -1) {
      pushText(source.slice(index));
      break;
    }
    if (next > index) pushText(source.slice(index, next));
    index = next;

    if (source.startsWith("<!--", index)) {
      const end = source.indexOf("-->", index + 4);
      if (end === -1) break;
      index = end + 3;
      continue;
    }
    if (source.startsWith("<!", index) || source.startsWith("<?", index)) {
      const end = source.indexOf(">", index);
      if (end === -1) break;
      index = end + 1;
      continue;
    }
    if (source.startsWith("</", index)) {
      const end = source.indexOf(">", index);
      if (end === -1) break;
      const tag = source.slice(index + 2, end).trim().toLowerCase();
      index = end + 1;
      for (let depth = stack.length - 1; depth > 0; depth -= 1) {
        if (stack[depth]!.tag === tag) {
          stack.length = depth;
          break;
        }
      }
      continue;
    }

    const open = TAG_OPEN.exec(source.slice(index, index + 80));
    if (!open) {
      pushText("<");
      index += 1;
      continue;
    }

    const tag = open[1]!.toLowerCase();
    let cursor = index + open[0].length;
    const attrs: Array<[string, string]> = [];
    let selfClosing = false;
    let finished = false;

    while (cursor < source.length) {
      const rest = source.slice(cursor, cursor + 1);
      if (/\s/.test(rest)) {
        cursor += 1;
        continue;
      }
      if (rest === ">") {
        cursor += 1;
        finished = true;
        break;
      }
      if (rest === "/") {
        selfClosing = source[cursor + 1] === ">";
        cursor += 1;
        continue;
      }
      const attribute = ATTRIBUTE.exec(source.slice(cursor));
      if (!attribute) {
        cursor += 1;
        continue;
      }
      const [whole, name, double, single, bare] = attribute;
      cursor += whole!.length;
      if (!attrs.some(([existing]) => existing.toLowerCase() === name!.toLowerCase())) {
        attrs.push([name!, decodeEntities(double ?? single ?? bare ?? "")]);
      }
    }
    if (!finished) break;

    const element: HtmlElement = { kind: "element", tag, attrs, children: [] };
    top().children.push(element);
    index = cursor;

    if (RAW_TEXT_TAGS.has(tag)) {
      const close = new RegExp(`</${tag}\\s*>`, "i").exec(source.slice(index));
      const end = close ? index + close.index : source.length;
      element.children.push({ kind: "text", value: source.slice(index, end) });
      index = close ? end + close[0].length : source.length;
      continue;
    }
    // <ff-device /> and SVG shapes may close themselves; other tags may not.
    const closesItself =
      VOID_TAGS.has(tag) || (selfClosing && (tag.startsWith("ff-") || stack.some((el) => el.tag === "svg") || tag === "svg"));
    if (!closesItself) stack.push(element);
  }

  return root.children;
};

export const serializeHtml = (nodes: HtmlNode[]): string =>
  nodes
    .map((node) => {
      if (node.kind === "text") return encodeText(node.value);
      const attrs = node.attrs
        .map(([name, value]) => (value === "" ? ` ${name}=""` : ` ${name}="${encodeAttribute(value)}"`))
        .join("");
      if (VOID_TAGS.has(node.tag)) return `<${node.tag}${attrs}>`;
      const body = RAW_TEXT_TAGS.has(node.tag)
        ? node.children.map((child) => (child.kind === "text" ? child.value : "")).join("")
        : serializeHtml(node.children);
      return `<${node.tag}${attrs}>${body}</${node.tag}>`;
    })
    .join("");

export const isElement = (node: HtmlNode): node is HtmlElement => node.kind === "element";

export const getAttr = (element: HtmlElement, name: string): string | undefined =>
  element.attrs.find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];

export const setAttr = (element: HtmlElement, name: string, value: string): void => {
  const existing = element.attrs.find(([key]) => key.toLowerCase() === name.toLowerCase());
  if (existing) existing[1] = value;
  else element.attrs.push([name, value]);
};

export const removeAttr = (element: HtmlElement, name: string): void => {
  element.attrs = element.attrs.filter(([key]) => key.toLowerCase() !== name.toLowerCase());
};

export const createElement = (
  tag: string,
  attrs: Record<string, string> = {},
  children: HtmlNode[] = []
): HtmlElement => ({ kind: "element", tag, attrs: Object.entries(attrs), children });

/** Visits every element, parents first. Return "skip" to leave out its children. */
export const walk = (
  nodes: HtmlNode[],
  visit: (element: HtmlElement, parent: HtmlElement | null) => void | "skip",
  parent: HtmlElement | null = null
): void => {
  for (const node of [...nodes]) {
    if (!isElement(node)) continue;
    if (visit(node, parent) !== "skip") walk(node.children, visit, node);
  }
};

export const find = (nodes: HtmlNode[], test: (element: HtmlElement) => boolean): HtmlElement | null => {
  for (const node of nodes) {
    if (!isElement(node)) continue;
    if (test(node)) return node;
    const inner = find(node.children, test);
    if (inner) return inner;
  }
  return null;
};

export const findAll = (nodes: HtmlNode[], test: (element: HtmlElement) => boolean): HtmlElement[] => {
  const found: HtmlElement[] = [];
  walk(nodes, (element) => {
    if (test(element)) found.push(element);
  });
  return found;
};

/** Rebuilds the tree. Return nodes to replace an element, or null to drop it. */
export const mapElements = (
  nodes: HtmlNode[],
  replace: (element: HtmlElement) => HtmlNode[] | null | undefined
): HtmlNode[] =>
  nodes.flatMap((node): HtmlNode[] => {
    if (!isElement(node)) return [node];
    const replacement = replace(node);
    if (replacement === null) return [];
    if (replacement) return replacement;
    return [{ ...node, children: mapElements(node.children, replace) }];
  });

export const textContent = (nodes: HtmlNode[]): string =>
  nodes.map((node) => (node.kind === "text" ? node.value : textContent(node.children))).join("");

/** Splits a style attribute without breaking on semicolons inside url(...) or quotes. */
export const parseStyle = (style: string): Array<[string, string]> => {
  const parts: string[] = [];
  let depth = 0;
  let quote = "";
  let current = "";
  for (const char of style) {
    if (quote) {
      if (char === quote) quote = "";
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === "(") {
      depth += 1;
    } else if (char === ")") {
      depth = Math.max(0, depth - 1);
    } else if (char === ";" && depth === 0) {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  parts.push(current);

  return parts.flatMap((part): Array<[string, string]> => {
    const colon = part.indexOf(":");
    if (colon === -1) return [];
    const property = part.slice(0, colon).trim();
    const value = part.slice(colon + 1).trim();
    if (!property || !value) return [];
    return [[property.startsWith("--") ? property : property.toLowerCase(), value]];
  });
};

export const formatStyle = (declarations: Array<[string, string]>): string =>
  declarations.map(([property, value]) => `${property}:${value}`).join(";");

export const mergeStyle = (style: string | undefined, changes: Record<string, string | null>): string => {
  const kept = parseStyle(style ?? "").filter(([property]) => !(property in changes));
  const added = Object.entries(changes).flatMap(([property, value]): Array<[string, string]> =>
    value === null ? [] : [[property, value]]
  );
  return formatStyle([...kept, ...added]);
};
