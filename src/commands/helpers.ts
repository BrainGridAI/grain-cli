import type { CliContext } from "../context.js";
import { printJson, printSuccess } from "../output/format.js";

/**
 * Emit the result of a mutating action: raw JSON in json mode, otherwise a
 * friendly success line.
 */
export function emitAction(ctx: CliContext, data: unknown, message: string): void {
  if (ctx.format === "json") {
    printJson(data);
  } else {
    printSuccess(message);
  }
}

/** Format ms offset as mm:ss (or h:mm:ss) for transcript timestamps. */
export function formatTimestamp(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = totalSeconds % 60;
  const mm = String(m).padStart(2, "0");
  const ss = String(s).padStart(2, "0");
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}
