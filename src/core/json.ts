/**
 * Reads JSON the way models write it: wrapped in prose or a code fence, with a
 * trailing comma, or cut off at the output limit.
 */

const balanced = (text: string, start: number): { end: number; open: string[]; inString: boolean } => {
  const open: string[] = [];
  let inString = false;
  let escaped = false;
  for (let index = start; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') inString = true;
    else if (char === "{" || char === "[") open.push(char === "{" ? "}" : "]");
    else if (char === "}" || char === "]") {
      open.pop();
      if (open.length === 0) return { end: index + 1, open, inString };
    }
  }
  return { end: text.length, open, inString };
};

const attempt = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
};

const tidy = (text: string): string =>
  text
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, " ")
    .replace(/^\s*\/\/.*$/gm, "")
    .replace(/,\s*([}\]])/g, "$1");

/** Returns the first object or array in the text, or null when there is none. */
export const extractJson = (raw: string): unknown => {
  const start = raw.search(/[{[]/);
  if (start === -1) return null;
  const { end, open, inString } = balanced(raw, start);
  const body = raw.slice(start, end);
  const direct = attempt(body) ?? attempt(tidy(body));
  if (direct !== undefined) return direct;
  if (open.length === 0) return null;

  // Cut off half-way: drop the unfinished part, close what is open.
  const closing = (list: string[]) => [...list].reverse().join("");
  const whole = attempt(tidy(`${body}${inString ? '"' : ""}${closing(open)}`));
  if (whole !== undefined) return whole;
  for (let cut = body.length; cut > 0; cut -= 1) {
    if (!/[,{[]/.test(body[cut - 1]!)) continue;
    const part = body.slice(0, body[cut - 1] === "," ? cut - 1 : cut);
    const state = balanced(part, 0);
    if (state.inString) continue;
    const repaired = attempt(tidy(part + closing(state.open)));
    if (repaired !== undefined) return repaired;
  }
  return null;
};
