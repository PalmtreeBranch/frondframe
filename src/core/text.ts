import {
  getAttr,
  isElement,
  parseHtml,
  serializeHtml,
  textContent,
  type HtmlElement,
  type HtmlNode,
} from "./html.ts";
import { DEVICE_FRAME_ATTR } from "./devices.ts";

/**
 * Text in and out of a screen, for translation. A sentence stays in one piece
 * even when part of it is styled: `Know your <1>next dose</1>`. The numbered
 * tags let a translation move the emphasis to where it belongs.
 */

export type TextUnit = {
  id: number;
  kind: "headline" | "text";
  text: string;
  /** Rough space the translation has, in characters. */
  budget: number;
};

const HEADINGS = new Set(["h1", "h2", "h3", "h4", "h5", "h6"]);
const BLOCK_TEXT = new Set([...HEADINGS, "p", "li", "button", "a", "label", "blockquote", "figcaption", "text"]);

const hasLetters = (value: string): boolean => /\p{L}/u.test(value);
const hasOwnText = (element: HtmlElement): boolean =>
  element.children.some((child) => child.kind === "text" && child.value.trim() !== "");

type Slot = { element: HtmlElement; inline: HtmlElement[] };

const flatten = (nodes: HtmlNode[], inline: HtmlElement[]): string =>
  nodes
    .map((node) => {
      if (!isElement(node)) return node.value.replace(/[<>]/g, "").replace(/\s+/g, " ");
      inline.push(node);
      const number = inline.length;
      const inner = flatten(node.children, inline);
      return inner ? `<${number}>${inner}</${number}>` : `<${number}/>`;
    })
    .join("");

const collect = (nodes: HtmlNode[]): Slot[] => {
  const slots: Slot[] = [];
  const visit = (list: HtmlNode[]) => {
    for (const node of list) {
      if (!isElement(node)) continue;
      if (getAttr(node, DEVICE_FRAME_ATTR) || getAttr(node, "data-ff-crop") || node.tag === "style") continue;
      const holdsText = BLOCK_TEXT.has(node.tag) ? textContent([node]).trim() !== "" : hasOwnText(node);
      if (holdsText && !(node.tag === "a" && node.children.some((child) => isElement(child) && BLOCK_TEXT.has(child.tag)))) {
        slots.push({ element: node, inline: [] });
      } else {
        visit(node.children);
      }
    }
  };
  visit(nodes);
  return slots;
};

const rebuild = (translation: string, inline: HtmlElement[]): HtmlNode[] | null => {
  const root: HtmlNode[] = [];
  const stack: Array<{ number: number; children: HtmlNode[] }> = [{ number: 0, children: root }];
  const used = new Set<number>();
  let last = 0;
  const push = (value: string) => {
    if (value) stack[stack.length - 1]!.children.push({ kind: "text", value });
  };
  for (const match of translation.matchAll(/<(\/?)(\d+)\s*(\/?)>/g)) {
    push(translation.slice(last, match.index));
    last = match.index + match[0].length;
    const number = Number(match[2]);
    if (match[1]) {
      if (stack.length < 2 || stack[stack.length - 1]!.number !== number) return null;
      stack.pop();
      continue;
    }
    const original = inline[number - 1];
    if (!original || used.has(number)) return null;
    used.add(number);
    const copy: HtmlElement = { ...original, attrs: original.attrs.map(([name, value]) => [name, value]), children: [] };
    stack[stack.length - 1]!.children.push(copy);
    if (!match[3]) stack.push({ number, children: copy.children });
    else copy.children = original.children;
  }
  push(translation.slice(last));
  return stack.length === 1 && used.size === inline.length ? root : null;
};

export type TextDocument = {
  units: TextUnit[];
  /** Returns the screen with the given texts; anything missing keeps the original. */
  apply: (translations: Map<number, string>) => string;
};

export const readTexts = (html: string): TextDocument => {
  const nodes = parseHtml(html);
  const slots = collect(nodes);
  const units: TextUnit[] = [];
  const byId = new Map<number, Slot>();

  slots.forEach((slot) => {
    const text = flatten(slot.element.children, slot.inline).trim();
    if (!hasLetters(text.replace(/<\/?\d+\s*\/?>/g, ""))) return;
    const id = units.length + 1;
    const plain = [...text.replace(/<\/?\d+\s*\/?>/g, "")].length;
    const headline = HEADINGS.has(slot.element.tag);
    byId.set(id, slot);
    units.push({ id, kind: headline ? "headline" : "text", text, budget: Math.max(headline ? 14 : 18, Math.ceil(plain * (headline ? 1.25 : 1.3))) });
  });

  return {
    units,
    apply: (translations) => {
      for (const [id, slot] of byId) {
        const translation = translations.get(id)?.trim();
        if (!translation) continue;
        const rebuilt = rebuild(translation, slot.inline);
        slot.element.children = rebuilt ?? [{ kind: "text", value: translation.replace(/<\/?\d+\s*\/?>/g, "") }];
      }
      return serializeHtml(nodes);
    },
  };
};
