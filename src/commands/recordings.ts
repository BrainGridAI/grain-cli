import { createReadStream, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import type { Command } from "commander";

import { GrainConfigError, GrainError } from "../api/errors.js";
import type {
  Participant,
  Recording,
  RecordingFilter,
  RecordingInclude,
  TranscriptSegment,
  TranscriptTextFormat,
} from "../api/types.js";
import type { CliContext } from "../context.js";
import { createContext, type GlobalOptions } from "../context.js";
import { color } from "../output/color.js";
import {
  formatDateTime,
  formatDuration,
  printItem,
  printItems,
  printJson,
  printText,
  writeOut,
  type Column,
} from "../output/format.js";
import { formatBytes, streamResponseToFile } from "../util/download.js";
import { ensureDir, fileExists, mediaExtension, slugify } from "../util/fs.js";
import { parseRecordingInclude } from "../util/include.js";
import { emitAction, formatTimestamp } from "./helpers.js";

const TRANSCRIPT_TEXT_FORMATS: readonly string[] = ["txt", "vtt", "srt"];

function collect(value: string, previous: string[]): string[] {
  return previous.concat([value]);
}

function ctxOf(command: Command): CliContext {
  return createContext(command.optsWithGlobals() as GlobalOptions);
}

// ---------------------------------------------------------------------------
// Columns
// ---------------------------------------------------------------------------

const recordingColumns: Column<Recording>[] = [
  { header: "id", get: (r) => r.id },
  { header: "title", get: (r) => r.title },
  { header: "start", get: (r) => formatDateTime(r.start_datetime) },
  { header: "duration", get: (r) => formatDuration(r.duration_ms) },
  { header: "source", get: (r) => r.source },
  { header: "media", get: (r) => r.media_type },
  { header: "teams", get: (r) => r.teams.map((t) => t.name).join(", ") },
  { header: "meeting_type", get: (r) => r.meeting_type?.name ?? "" },
  { header: "participants", get: (r) => (r.participants ? String(r.participants.length) : "") },
  { header: "tags", get: (r) => r.tags.join(", ") },
];

const participantColumns: Column<Participant>[] = [
  { header: "id", get: (p) => p.id },
  { header: "name", get: (p) => p.name },
  { header: "email", get: (p) => p.email ?? "" },
  { header: "scope", get: (p) => p.scope },
  { header: "attended", get: (p) => (p.confirmed_attendee ? "yes" : "no") },
];

const transcriptColumns: Column<TranscriptSegment>[] = [
  { header: "time", get: (s) => formatTimestamp(s.start) },
  { header: "speaker", get: (s) => s.speaker },
  { header: "text", get: (s) => s.text },
];

// ---------------------------------------------------------------------------
// Filter building
// ---------------------------------------------------------------------------

interface ListFlags {
  after?: string;
  before?: string;
  title?: string;
  team?: string;
  meetingType?: string;
  scope?: string;
  attendance?: string;
}

function buildFilter(flags: ListFlags): RecordingFilter | undefined {
  const filter: RecordingFilter = {};
  if (flags.after) filter.after_datetime = flags.after;
  if (flags.before) filter.before_datetime = flags.before;
  if (flags.title) filter.title_search = flags.title;
  if (flags.team) filter.team = flags.team;
  if (flags.meetingType) filter.meeting_type = flags.meetingType;
  if (flags.scope) {
    if (flags.scope !== "internal" && flags.scope !== "external") {
      throw new GrainConfigError(`--scope must be "internal" or "external", got "${flags.scope}".`);
    }
    filter.participant_scope = flags.scope;
  }
  if (flags.attendance) {
    if (flags.attendance !== "hosted" && flags.attendance !== "attended") {
      throw new GrainConfigError(`--attendance must be "hosted" or "attended", got "${flags.attendance}".`);
    }
    filter.attendance = flags.attendance;
  }
  return Object.keys(filter).length > 0 ? filter : undefined;
}

// ---------------------------------------------------------------------------
// Registration
// ---------------------------------------------------------------------------

export function registerRecordingsCommands(program: Command): void {
  const rec = program
    .command("recordings")
    .aliases(["rec", "recording"])
    .description("List, fetch, export, upload and manage recordings");

  // --- list ---
  rec
    .command("list")
    .alias("ls")
    .description("List recordings (newest first), with optional filters")
    .option("--after <datetime>", "only recordings before this ISO8601 date (inclusive)")
    .option("--before <datetime>", "only recordings after this ISO8601 date (exclusive)")
    .option("--title <text>", "filter by title search")
    .option("--team <uuid>", "filter by team id")
    .option("--meeting-type <uuid>", "filter by meeting type id")
    .option("--scope <scope>", "participant scope: internal | external")
    .option("--attendance <mode>", "personal API only: hosted | attended")
    .option("-i, --include <list>", "include extra data (participants, ai_summary, …; repeatable/comma)", collect, [])
    .option("--cursor <cursor>", "start from a pagination cursor")
    .option("-n, --limit <n>", "maximum number of recordings to return")
    .option("--all", "fetch every page (follow cursors)")
    .action(async (opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const filter = buildFilter(opts);
      const include = parseRecordingInclude(opts.include);
      const baseRequest = {
        ...(filter ? { filter } : {}),
        ...(include ? { include } : {}),
        ...(opts.cursor ? { cursor: opts.cursor as string } : {}),
      };

      if (opts.all || opts.limit) {
        const limit = opts.limit ? Number(opts.limit) : undefined;
        if (limit != null && (!Number.isInteger(limit) || limit <= 0)) {
          throw new GrainConfigError("--limit must be a positive integer.");
        }
        const recordings = await ctx.client.collectRecordings(baseRequest, limit);
        printItems(recordings, recordingColumns, { format: ctx.format, fields: ctx.fields });
        return;
      }

      const page = await ctx.client.listRecordings(baseRequest);
      printItems(page.recordings, recordingColumns, { format: ctx.format, fields: ctx.fields });
      if (page.cursor && ctx.format === "table") {
        process.stderr.write(
          color.dim(`\nMore results available. Re-run with --cursor ${page.cursor}\n`) +
            color.dim("or pass --all to fetch everything.\n"),
        );
      }
    });

  // --- get ---
  rec
    .command("get <recordingId>")
    .description("Get a single recording")
    .option("-i, --include <list>", "include extra data (participants, ai_summary, all, …)", collect, [])
    .action(async (recordingId: string, opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const include = parseRecordingInclude(opts.include);
      const recording = await ctx.client.getRecording(recordingId, include);
      if (ctx.format === "json") {
        printJson(recording);
      } else {
        printItem(recording as unknown as Record<string, unknown>, recordingColumns as never, {
          format: ctx.format,
          fields: ctx.fields,
        });
      }
    });

  // --- transcript ---
  rec
    .command("transcript <recordingId>")
    .description("Get a recording transcript (json segments or txt/vtt/srt)")
    .option("-f, --format <format>", "json | txt | vtt | srt", "json")
    .option("--out <file>", "write to a file instead of stdout")
    .action(async (recordingId: string, opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const format = String(opts.format).toLowerCase();

      if (format === "json") {
        const segments = await ctx.client.getTranscript(recordingId);
        if (opts.out) {
          writeFileSync(opts.out, `${JSON.stringify(segments, null, 2)}\n`);
          process.stderr.write(color.green(`✓ wrote ${opts.out}\n`));
        } else {
          printItems(segments, transcriptColumns, { format: ctx.format, fields: ctx.fields });
        }
        return;
      }

      if (!TRANSCRIPT_TEXT_FORMATS.includes(format)) {
        throw new GrainConfigError(`--format must be one of json, txt, vtt, srt (got "${opts.format}").`);
      }
      const text = await ctx.client.getTranscriptText(recordingId, format as TranscriptTextFormat);
      if (opts.out) {
        writeFileSync(opts.out, text);
        process.stderr.write(color.green(`✓ wrote ${opts.out}\n`));
      } else {
        printText(text);
      }
    });

  // --- download ---
  rec
    .command("download <recordingId>")
    .alias("dl")
    .description("Download the recording media file")
    .option("--out <file>", "output path (default: <recordingId>.<ext>)")
    .option("--force", "overwrite an existing file")
    .action(async (recordingId: string, opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const response = await ctx.client.downloadRecording(recordingId);
      const ext = mediaExtension(undefined, response.headers.get("content-type"));
      const dest = (opts.out as string) ?? `${recordingId}.${ext}`;
      if (!opts.force && fileExists(dest)) {
        throw new GrainConfigError(`${dest} already exists. Use --force to overwrite.`);
      }
      const reporter = progressReporter(`↓ ${dest}`);
      const bytes = await streamResponseToFile(response, dest, reporter.update);
      reporter.done();
      if (ctx.format === "json") {
        printJson({ path: dest, bytes });
      } else {
        process.stderr.write(color.green(`✓ saved ${dest} (${formatBytes(bytes)})\n`));
      }
    });

  // --- export (summary + video + transcript + participants) ---
  rec
    .command("export [recordingId]")
    .description("Export a meeting's summary, video, transcript and participants to a folder")
    .option("--out <dir>", "output directory (default: ./grain-export)")
    .option("--no-video", "skip downloading the video/audio file")
    .option("--transcript-format <list>", "transcript text formats to write (txt,vtt,srt)", "txt")
    .option("-i, --include <list>", "additional includes (hubspot, private_notes, …)", collect, [])
    .option("--force", "overwrite existing files")
    // Bulk selection (when no recordingId is given):
    .option("--all", "export every recording matching the filters")
    .option("--limit <n>", "max recordings to export in bulk mode")
    .option("--after <datetime>", "bulk filter: recordings before this ISO8601 date")
    .option("--before <datetime>", "bulk filter: recordings after this ISO8601 date")
    .option("--title <text>", "bulk filter: title search")
    .option("--team <uuid>", "bulk filter: team id")
    .option("--meeting-type <uuid>", "bulk filter: meeting type id")
    .option("--scope <scope>", "bulk filter: internal | external")
    .action(async (recordingId: string | undefined, opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      await runExport(ctx, recordingId, opts);
    });

  // --- upload ---
  rec
    .command("upload <file>")
    .description("Upload a local .mp4/.mov/.mp3/.m4a as a new recording")
    .option("--filename <name>", "filename to register (default: basename of file)")
    .option("--user-id <uuid>", "owner user id (required for Workspace tokens)")
    .action(async (file: string, opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      if (!fileExists(file)) throw new GrainConfigError(`File not found: ${file}`);
      const stat = statSync(file);
      const filename = (opts.filename as string) ?? file.split(/[\\/]/).pop() ?? "recording.mp4";

      const upload = await ctx.client.createUploadUrl({
        filename,
        ...(opts.userId ? { user_id: opts.userId as string } : {}),
      });
      if (stat.size > upload.max_upload_bytes) {
        throw new GrainConfigError(
          `File is ${formatBytes(stat.size)} but the max upload size is ${formatBytes(upload.max_upload_bytes)}.`,
        );
      }

      const reporter = progressReporter(`↑ ${filename}`);
      let sent = 0;
      const stream = createReadStream(file);
      stream.on("data", (chunk) => {
        sent += chunk.length;
        reporter.update({ bytes: sent, total: stat.size });
      });
      await ctx.client.uploadToUrl(upload.url, stream, {
        contentType: contentTypeFor(filename),
        contentLength: stat.size,
      });
      reporter.done();

      if (ctx.format === "json") {
        printJson({ uuid: upload.uuid, filename, bytes: stat.size });
      } else {
        process.stderr.write(
          color.green(`✓ uploaded ${filename} (upload id ${upload.uuid})\n`) +
            color.dim("Grain is now processing the file; watch an upload_status hook for the result.\n"),
        );
      }
    });

  // --- update ---
  rec
    .command("update <recordingId>")
    .description("Update a recording (currently: title)")
    .requiredOption("--title <title>", "new title")
    .action(async (recordingId: string, opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const res = await ctx.client.updateRecording(recordingId, opts.title as string);
      emitAction(ctx, res, `updated recording ${recordingId}`);
    });

  // --- tag / untag ---
  rec
    .command("tag <recordingId> <tag>")
    .description("Add a tag to a recording")
    .action(async (recordingId: string, tag: string, _opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const res = await ctx.client.addTag(recordingId, tag);
      emitAction(ctx, res, `tagged ${recordingId} with "${tag}"`);
    });

  rec
    .command("untag <recordingId> <tag>")
    .description("Remove a tag from a recording")
    .action(async (recordingId: string, tag: string, _opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const res = await ctx.client.removeTag(recordingId, tag);
      emitAction(ctx, res, `removed tag "${tag}" from ${recordingId}`);
    });

  // --- share / unshare ---
  rec
    .command("share <recordingId>")
    .description("Share a recording with a user or a team")
    .option("--user <uuid>", "user id to share with")
    .option("--team <uuid>", "team id to share with")
    .action(async (recordingId: string, opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const { user, team } = requireOneTarget(opts);
      if (user) {
        const res = await ctx.client.shareToUser(recordingId, user);
        emitAction(ctx, res, `shared ${recordingId} with user ${user}`);
      } else {
        const res = await ctx.client.shareToTeam(recordingId, team!);
        emitAction(ctx, res, `shared ${recordingId} with team ${team}`);
      }
    });

  rec
    .command("unshare <recordingId>")
    .description("Unshare a recording from a user or a team")
    .option("--user <uuid>", "user id to unshare from")
    .option("--team <uuid>", "team id to unshare from")
    .action(async (recordingId: string, opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const { user, team } = requireOneTarget(opts);
      if (user) {
        const res = await ctx.client.unshareFromUser(recordingId, user);
        emitAction(ctx, res, `unshared ${recordingId} from user ${user}`);
      } else {
        const res = await ctx.client.unshareFromTeam(recordingId, team!);
        emitAction(ctx, res, `unshared ${recordingId} from team ${team}`);
      }
    });
}

function requireOneTarget(opts: { user?: string; team?: string }): { user?: string; team?: string } {
  if (opts.user && opts.team) throw new GrainConfigError("Pass only one of --user or --team.");
  if (!opts.user && !opts.team) throw new GrainConfigError("Pass one of --user <uuid> or --team <uuid>.");
  return { user: opts.user, team: opts.team };
}

// ---------------------------------------------------------------------------
// Export implementation
// ---------------------------------------------------------------------------

interface ExportOptions {
  out?: string;
  video?: boolean; // commander sets false with --no-video
  transcriptFormat?: string;
  include?: string[];
  force?: boolean;
  all?: boolean;
  limit?: string;
  after?: string;
  before?: string;
  title?: string;
  team?: string;
  meetingType?: string;
  scope?: string;
}

const EXPORT_DEFAULT_INCLUDE: RecordingInclude = {
  participants: true,
  ai_summary: true,
  ai_action_items: true,
  calendar_event: true,
  highlights: true,
};

async function runExport(ctx: CliContext, recordingId: string | undefined, opts: ExportOptions): Promise<void> {
  const baseDir = opts.out ?? "grain-export";
  const textFormats: TranscriptTextFormat[] = (opts.transcriptFormat ?? "txt")
    .split(",")
    .map((f) => f.trim().toLowerCase())
    .filter(Boolean)
    .map((f) => {
      if (!TRANSCRIPT_TEXT_FORMATS.includes(f)) {
        throw new GrainConfigError(
          `--transcript-format values must be from ${TRANSCRIPT_TEXT_FORMATS.join(", ")} (got "${f}").`,
        );
      }
      return f as TranscriptTextFormat;
    });

  const extraInclude = parseRecordingInclude(opts.include) ?? {};
  const include: RecordingInclude = { ...EXPORT_DEFAULT_INCLUDE, ...extraInclude };

  let targets: string[];
  let singleTargetDir = false;
  if (recordingId) {
    targets = [recordingId];
    // With an explicit id and an explicit --out, treat --out as the recording's folder.
    singleTargetDir = Boolean(opts.out);
  } else {
    const filter = buildFilter(opts);
    if (!opts.all && !filter) {
      throw new GrainConfigError(
        "Provide a <recordingId>, or use --all / filters (--after, --title, …) to export in bulk.",
      );
    }
    let limit: number | undefined;
    if (opts.limit != null) {
      limit = Number(opts.limit);
      if (!Number.isInteger(limit) || limit <= 0) {
        throw new GrainConfigError("--limit must be a positive integer.");
      }
    }
    process.stderr.write(color.dim("Listing recordings to export…\n"));
    const recordings = await ctx.client.collectRecordings(filter ? { filter } : {}, limit);
    targets = recordings.map((r) => r.id);
    if (targets.length === 0) {
      process.stderr.write(color.yellow("No recordings matched.\n"));
      return;
    }
    process.stderr.write(color.dim(`Exporting ${targets.length} recording(s) to ${baseDir}/\n`));
  }

  const results: Array<{ id: string; dir?: string; files?: string[]; error?: string }> = [];
  let succeeded = 0;
  let failed = 0;
  for (const id of targets) {
    try {
      const recording = await ctx.client.getRecording(id, include);
      const dir = singleTargetDir ? baseDir : join(baseDir, folderName(recording));
      const files = await exportOne(ctx, recording, dir, {
        textFormats,
        video: opts.video !== false,
        force: Boolean(opts.force),
      });
      results.push({ id, dir, files });
      succeeded += 1;
      if (ctx.format !== "json") {
        process.stderr.write(color.green(`✓ ${recording.title || id} → ${dir} (${files.length} files)\n`));
      }
    } catch (err) {
      // Don't let one bad recording abort a whole bulk export.
      failed += 1;
      const message = (err as Error).message;
      results.push({ id, error: message });
      process.stderr.write(color.yellow(`✗ ${id} failed: ${message}\n`));
    }
  }

  // Always emit the manifest so partial progress is never lost.
  if (ctx.format === "json") {
    printJson(results);
  } else {
    writeOut(color.bold(`\nExported ${succeeded} recording(s)${failed ? `, ${failed} failed` : ""}.`));
  }

  // If nothing succeeded, surface a non-zero exit code.
  if (succeeded === 0 && failed > 0) {
    throw new GrainError(`Export failed for all ${failed} recording(s).`);
  }
}

function folderName(recording: Recording): string {
  const shortId = recording.id.slice(0, 8);
  return `${slugify(recording.title)}-${shortId}`;
}

async function exportOne(
  ctx: CliContext,
  recording: Recording,
  dir: string,
  opts: { textFormats: TranscriptTextFormat[]; video: boolean; force: boolean },
): Promise<string[]> {
  ensureDir(dir);
  const written: string[] = [];

  const write = (name: string, contents: string) => {
    const path = join(dir, name);
    if (!opts.force && fileExists(path)) return;
    writeFileSync(path, contents);
    written.push(name);
  };

  // Metadata (full recording payload).
  write("metadata.json", `${JSON.stringify(recording, null, 2)}\n`);

  // Summary.
  if (recording.ai_summary?.text) {
    write("summary.md", ensureTrailingNewline(recording.ai_summary.text));
  }

  // Action items.
  if (recording.ai_action_items && recording.ai_action_items.length > 0) {
    write("action-items.json", `${JSON.stringify(recording.ai_action_items, null, 2)}\n`);
  }

  // Participants (structured: json + csv).
  const participants = recording.participants ?? [];
  write("participants.json", `${JSON.stringify(participants, null, 2)}\n`);
  write("participants.csv", participantsCsv(participants));

  // Highlights.
  if (recording.highlights && recording.highlights.length > 0) {
    write("highlights.json", `${JSON.stringify(recording.highlights, null, 2)}\n`);
  }

  // Transcript: always JSON, plus requested text formats.
  try {
    const segments = await ctx.client.getTranscript(recording.id);
    write("transcript.json", `${JSON.stringify(segments, null, 2)}\n`);
  } catch (err) {
    process.stderr.write(color.yellow(`  transcript.json skipped: ${(err as Error).message}\n`));
  }
  for (const fmt of opts.textFormats) {
    try {
      const text = await ctx.client.getTranscriptText(recording.id, fmt);
      write(`transcript.${fmt}`, text);
    } catch (err) {
      process.stderr.write(color.yellow(`  transcript.${fmt} skipped: ${(err as Error).message}\n`));
    }
  }

  // Video / audio. Skip the network call entirely if a media file already exists
  // (unless --force), since the extension is only known after the request.
  if (opts.video && (opts.force || !existingVideoFile(dir))) {
    try {
      const response = await ctx.client.downloadRecording(recording.id);
      const ext = mediaExtension(recording.media_type, response.headers.get("content-type"));
      const name = `video.${ext}`;
      const path = join(dir, name);
      if (!opts.force && fileExists(path)) {
        await response.body?.cancel().catch(() => undefined);
      } else {
        const reporter = progressReporter(`  ↓ ${name}`);
        await streamResponseToFile(response, path, reporter.update);
        reporter.done();
        written.push(name);
      }
    } catch (err) {
      process.stderr.write(color.yellow(`  video skipped: ${(err as Error).message}\n`));
    }
  }

  return written;
}

const VIDEO_FILE_RE = /^video\.(mp4|mov|mp3|m4a)$/i;

function existingVideoFile(dir: string): boolean {
  try {
    return readdirSync(dir).some((f) => VIDEO_FILE_RE.test(f));
  } catch {
    return false;
  }
}

function participantsCsv(participants: Participant[]): string {
  const header = "id,name,email,scope,confirmed_attendee,hs_contact_id";
  const escape = (v: string) => (/[",\n\r]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const rows = participants.map((p) =>
    [p.id, p.name, p.email ?? "", p.scope, String(p.confirmed_attendee), p.hs_contact_id ?? ""]
      .map((v) => escape(String(v)))
      .join(","),
  );
  return `${[header, ...rows].join("\n")}\n`;
}

function ensureTrailingNewline(text: string): string {
  return text.endsWith("\n") ? text : `${text}\n`;
}

// ---------------------------------------------------------------------------
// Small helpers
// ---------------------------------------------------------------------------

function contentTypeFor(filename: string): string {
  const ext = filename.toLowerCase().split(".").pop() ?? "";
  switch (ext) {
    case "mp4":
      return "video/mp4";
    case "mov":
      return "video/quicktime";
    case "mp3":
      return "audio/mpeg";
    case "m4a":
      return "audio/mp4";
    default:
      return "application/octet-stream";
  }
}

interface Reporter {
  update: (progress: { bytes: number; total: number | null }) => void;
  done: () => void;
}

function progressReporter(label: string): Reporter {
  const isTty = process.stderr.isTTY;
  let last = 0;
  return {
    update({ bytes, total }): void {
      if (!isTty) return;
      const now = Date.now();
      if (now - last < 100 && !(total != null && bytes >= total)) return;
      last = now;
      const pct = total ? ` ${Math.floor((bytes / total) * 100)}%` : "";
      const totalStr = total ? `/${formatBytes(total)}` : "";
      process.stderr.write(`\r${label} ${formatBytes(bytes)}${totalStr}${pct}   `);
    },
    done(): void {
      if (isTty) process.stderr.write("\n");
    },
  };
}
