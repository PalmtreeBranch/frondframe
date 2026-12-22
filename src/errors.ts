/** An error with a code for programs and a next step for people and assistants. */
export class FrondFrameError extends Error {
  readonly code: string;
  readonly next: string;

  constructor(code: string, message: string, next = "") {
    super(message);
    this.name = "FrondFrameError";
    this.code = code;
    this.next = next;
  }
}

export const toFrondFrameError = (error: unknown): FrondFrameError => {
  if (error instanceof FrondFrameError) return error;
  const system = error as { code?: unknown; path?: unknown };
  if (system?.code === "EACCES" || system?.code === "EPERM" || system?.code === "EROFS") {
    return new FrondFrameError("no_access", `No permission for ${String(system.path ?? "this file")}.`, "Choose a folder you can write to.");
  }
  if (system?.code === "ENOSPC") return new FrondFrameError("disk_full", "The disk is full.", "Free some space and try again.");
  return new FrondFrameError("unexpected", error instanceof Error ? error.message : String(error));
};
