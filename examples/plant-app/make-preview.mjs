// Draws the example and puts its screens side by side, for the README.
// Run it from the package folder, after npm run build: node examples/plant-app/make-preview.mjs
import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { openProject, Studio } from "frondframe";

const at = (name) => fileURLToPath(new URL(name, import.meta.url));
const studio = new Studio();
const project = await openProject(at("."));

for (const [file, language] of [["preview.jpg"], ["preview-german.jpg", "German"]]) {
  const { screens, warnings } = await studio.render(project, { language });
  warnings.forEach((warning) => console.warn(warning));
  await writeFile(at(file), await studio.renderer.sheet(screens.map(({ png }) => png), { width: 420, gap: 16, maxBytes: 220_000 }));
}
await studio.close();
