import { existsSync, mkdirSync } from "node:fs";

/** Turn a title into a filesystem-safe slug. */
export function slugify(input: string, fallback = "recording"): string {
  const slug = input
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return slug || fallback;
}

export function ensureDir(path: string): void {
  if (!existsSync(path)) mkdirSync(path, { recursive: true });
}

export function fileExists(path: string): boolean {
  return existsSync(path);
}

/** Map a Grain media_type / content-type to a file extension. */
export function mediaExtension(mediaType: string | undefined, contentType: string | null): string {
  const ct = (contentType ?? "").toLowerCase();
  // Check specific container types before the generic audio/video fallbacks.
  if (ct.includes("quicktime") || ct.includes("mov")) return "mov";
  if (ct.includes("m4a") || ct.includes("x-m4a") || ct.includes("mp4a")) return "m4a";
  if (ct.includes("mpeg") || ct.includes("mp3")) return "mp3";
  if (ct.includes("mp4") || ct.includes("video")) return "mp4";
  if (mediaType === "audio") return "mp3";
  return "mp4";
}
