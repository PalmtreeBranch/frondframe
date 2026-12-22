import assert from "node:assert/strict";
import { test } from "node:test";
import { find, getAttr, mergeStyle, parseHtml, parseStyle, serializeHtml, textContent } from "../src/core/html.ts";
import { extractJson } from "../src/core/json.ts";

test("HTML survives a round trip", () => {
  const source = `<div style="color:red" data-x="a &amp; b"><p>1 &lt; 2 &amp; 3</p><br><svg viewBox="0 0 1 1"><path d="M0 0"></path></svg></div>`;
  assert.equal(serializeHtml(parseHtml(source)), source);
});

test("output that is still being streamed always parses", () => {
  const source = `<div style="width:10px"><h1 class="a b">Hello <em>there</em></h1><p>More</p></div>`;
  for (let length = 0; length <= source.length; length += 1) {
    const html = serializeHtml(parseHtml(source.slice(0, length)));
    assert.equal(serializeHtml(parseHtml(html)), html);
    assert.equal((html.match(/<div/g) ?? []).length, (html.match(/<\/div>/g) ?? []).length);
  }
});

test("a stray closing tag does not close its parents", () => {
  const nodes = parseHtml("<div><p>a</b></p><p>b</p></div>");
  assert.equal(textContent(nodes), "ab");
  assert.equal(find(nodes, (element) => element.tag === "div")!.children.length, 2);
});

test("styles are split outside of url() and quotes only", () => {
  const style = `background:url("data:image/png;base64,AA=="); color: red;font-family:'A;B'`;
  assert.deepEqual(parseStyle(style).map(([name]) => name), ["background", "color", "font-family"]);
  assert.equal(mergeStyle(style, { color: null, width: "1px" }).includes("color:red"), false);
  assert.match(mergeStyle(style, { width: "1px" }), /width:1px$/);
});

test("the first of two equal attributes wins, as in a browser", () => {
  const [node] = parseHtml(`<p id="a" ID="b">x</p>`);
  assert.equal(node!.kind === "element" && getAttr(node!, "id"), "a");
});

test("JSON is read from prose, code fences and cut-off answers", () => {
  assert.deepEqual(extractJson('Sure!\n```json\n{"a": [1, 2,],}\n```\nDone.'), { a: [1, 2] });
  assert.deepEqual(extractJson('{"a":{"b":"x"},"c":["one","tw'), { a: { b: "x" }, c: ["one", "tw"] });
  assert.deepEqual(extractJson('{"text":"a } inside","n":1}'), { text: "a } inside", n: 1 });
  assert.equal(extractJson("no object here"), null);
});
