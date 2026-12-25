import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { ROOT } from "./support.ts";

test("src/core stays pure: no node:* or third-party imports", async () => {
  const dir = path.join(ROOT, "src/core");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".ts"));
  assert.ok(files.length > 0);
  const violations: string[] = [];
  for (const file of files) {
    const text = await readFile(path.join(dir, file), "utf8");
    for (const match of text.matchAll(/(?:^|\n)\s*(?:import|export)\s+(?:type\s+)?(?:[\s\S]*?\sfrom\s+)?["']([^"']+)["']/g)) {
      const specifier = match[1]!;
      if (!specifier.startsWith("./") && !specifier.startsWith("../")) {
        violations.push(`${file}: ${specifier}`);
      } else if (specifier.startsWith("../")) {
        violations.push(`${file}: escapes src/core via ${specifier}`);
      }
    }
    if (/\b(?:process\.|Buffer\.|require\()/.test(text)) {
      violations.push(`${file}: references Node global (process/Buffer/require)`);
    }
  }
  assert.deepEqual(violations, []);
});
