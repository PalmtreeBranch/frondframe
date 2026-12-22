import { readFileSync } from "node:fs";

/** The version in package.json, wherever this file was compiled to. */
export const VERSION: string = (() => {
  for (const up of ["../package.json", "../../package.json"]) {
    try {
      const manifest = JSON.parse(readFileSync(new URL(up, import.meta.url), "utf8")) as { name?: string; version?: string };
      if (manifest.name === "frondframe" && manifest.version) return manifest.version;
    } catch {
      // Look one folder further up.
    }
  }
  return "0.0.0";
})();
