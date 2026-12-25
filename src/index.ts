/**
 * For people who want to build on FrondFrame instead of running it.
 *
 *   import { Studio, exportSet } from "frondframe";
 *
 *   const studio = new Studio();
 *   const { project } = await studio.create({ screenshots: ["./shots"], brief: "…" });
 *   await studio.setPlan(project, plan);
 *   await studio.draw(project);
 *   await exportSet(studio, project);
 *   await studio.close();
 */
export { Studio, type CreateInput, type Drawing, type DrawInput, type DrawnScreen, type PlanChange, type ScreenSource, type StudioOptions } from "./studio.ts";
export { exportSet, type ExportedGroup, type ExportInput, type ExportResult } from "./export.ts";
export { editWithModel, planWithModel, translateWithModel, type EditResult } from "./assist.ts";
export { Ai, type AiOptions, type Answer, type Question, type Usage } from "./providers.ts";
export { createServer, type ServerOptions } from "./mcp.ts";
export { startMcpHttpServer, isLoopbackHost, type HttpMcpOptions, type RunningHttpMcp } from "./mcp-http.ts";
export { Renderer, DiskFontCache, MemoryFontCache, defaultFontCacheDir, type FontCache, type FontFile, type Rendered, type RenderJob, type RendererOptions } from "./render.ts";
export { FsProjectStore, type ProjectStore } from "./store.ts";
export { openProject, saveProject, type Project, type ProjectData, type ScreenEdit } from "./project.ts";
export { FrondFrameError } from "./errors.ts";
export { type SetText } from "./set.ts";

export { normalizePlan, mergePlan, type BackdropShape, type DesignOptions, type ScreenPlan, type SetPlan } from "./core/plan.ts";
export { planPrompt, revisePrompt, editPrompt, translatePrompt, type Prompt } from "./core/prompts.ts";
export { STORE_LIMITS, STORE_SIZES, type DeviceType, type Store, type StoreSize } from "./core/sizes.ts";
export { DESIGN_STYLES } from "./core/styles.ts";
export { FONT_LIBRARY } from "./core/fonts.ts";
export { LOCALES, type Locale } from "./core/locales.ts";
