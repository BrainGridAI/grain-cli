import { createRequire } from "node:module";

import { Command, Option } from "commander";

import { GrainApiError, GrainAuthError, GrainConfigError, GrainError, GrainNetworkError } from "./api/errors.js";
import { CURRENT_API_VERSION } from "./api/types.js";
import { refreshActiveProfileIfNeeded } from "./commands/auth.js";
import { registerAuthCommands } from "./commands/auth.js";
import { registerConfigCommands } from "./commands/config.js";
import { registerDirectoryCommands } from "./commands/directory.js";
import { registerHooksCommands } from "./commands/hooks.js";
import { registerRecordingsCommands } from "./commands/recordings.js";
import type { GlobalOptions } from "./context.js";
import { color } from "./output/color.js";

function readVersion(): string {
  try {
    const require = createRequire(import.meta.url);
    const pkg = require("../package.json") as { version?: string };
    return pkg.version ?? "0.0.0";
  } catch {
    return "0.0.0";
  }
}

const GLOBAL_OPTION_SPECS: Array<[string, string]> = [
  ["--token <token>", "API token (Personal, Workspace, or OAuth access token)"],
  ["--profile <name>", "configuration profile to use"],
  ["--base-url <url>", "override the API base URL"],
  ["--api-version <version>", `Public-Api-Version header (default ${CURRENT_API_VERSION})`],
  ["-o, --output <format>", "output format: table | json | csv"],
  ["--fields <list>", "comma-separated columns to show (table/csv)"],
  ["--no-color", "disable colored output"],
  ["--debug", "log HTTP requests to stderr"],
  ["--timeout <ms>", "per-request timeout in milliseconds"],
  ["--max-retries <n>", "max retries on 429/5xx/network errors"],
  ["--no-retry", "disable automatic retries"],
];

/**
 * Attach the shared options to a command so they can be placed after the command
 * path. Options whose flag the command already defines are skipped.
 */
export function addGlobalOptions(command: Command): Command {
  const existingLongs = new Set(command.options.map((o) => o.long).filter(Boolean) as string[]);
  const existingShorts = new Set(command.options.map((o) => o.short).filter(Boolean) as string[]);
  for (const [flags, description] of GLOBAL_OPTION_SPECS) {
    const option = new Option(flags, description);
    if (option.long && existingLongs.has(option.long)) continue;
    if (option.short && existingShorts.has(option.short)) continue;
    command.addOption(option);
  }
  return command;
}

/** Attach the shared options to every leaf command (a command with no subcommands). */
function attachGlobalOptionsToLeaves(command: Command): void {
  if (command.commands.length === 0) {
    addGlobalOptions(command);
    return;
  }
  for (const sub of command.commands) attachGlobalOptionsToLeaves(sub);
}

export function buildProgram(): Command {
  const program = new Command();

  program
    .name("grain")
    .description("Comprehensive command-line interface for the Grain API (v2)")
    .version(readVersion(), "-v, --version", "print the CLI version")
    .showHelpAfterError("(add --help for usage)");

  program.addHelpText(
    "after",
    `
Global options (available on every command, placed after the command):
  --token <token>          API token (PAT / WAT / OAuth access token)
  --profile <name>         configuration profile to use
  --base-url <url>         override the API base URL
  --api-version <version>  Public-Api-Version header
  -o, --output <format>    output format: table | json | csv
  --fields <list>          comma-separated columns to show (table/csv)
  --no-color               disable colored output
  --debug                  log HTTP requests to stderr
  --timeout <ms>           per-request timeout in milliseconds
  --max-retries <n>        retries on 429/5xx/network errors (--no-retry to disable)

Environment variables:
  GRAIN_API_TOKEN    API token (overrides the stored profile token)
  GRAIN_BASE_URL     API base URL
  GRAIN_API_VERSION  Public-Api-Version header value
  GRAIN_PROFILE      default profile name
  GRAIN_CONFIG_DIR   directory for the config file
  NO_COLOR           disable colored output

Examples:
  grain auth login                              store a Personal Access Token
  grain recordings list --limit 20              list your 20 most recent recordings
  grain recordings export <id> --out ./meeting  save summary, video, transcript, participants
  grain recordings transcript <id> -f srt       print an SRT transcript
  grain hooks create --type recording_added --url https://example.com/hook
`,
  );

  // Refresh an expired OAuth token before commands that hit the API (auth/config
  // manage their own credentials, so they are skipped).
  program.hook("preAction", async (_thisCommand, actionCommand) => {
    const top = topLevelName(actionCommand);
    if (top === "auth" || top === "config" || top === "help") return;
    await refreshActiveProfileIfNeeded(actionCommand.optsWithGlobals<GlobalOptions>());
  });

  registerAuthCommands(program);
  registerRecordingsCommands(program);
  registerHooksCommands(program);
  registerDirectoryCommands(program);
  registerConfigCommands(program);

  attachGlobalOptionsToLeaves(program);

  return program;
}

function topLevelName(command: Command): string {
  let current: Command = command;
  while (current.parent && current.parent.parent) {
    current = current.parent;
  }
  return current.name();
}

export async function run(argv: string[] = process.argv): Promise<void> {
  const program = buildProgram();
  try {
    await program.parseAsync(argv);
  } catch (err) {
    handleError(err);
    process.exitCode = exitCodeFor(err);
  }
}

function exitCodeFor(err: unknown): number {
  if (err instanceof GrainConfigError) return 2;
  if (err instanceof GrainApiError) return 1;
  return 1;
}

function handleError(err: unknown): void {
  const write = (msg: string) => process.stderr.write(`${msg}\n`);

  if (err instanceof GrainApiError) {
    write(color.red(`✗ ${err.message}`));
    if (err.isAuth) {
      write(color.dim("  Your token may be missing, invalid, or lack access. Try `grain auth status`."));
    }
    if (err.isRateLimit && err.retryAfter) {
      write(color.dim(`  Rate limited. Retry after ${err.retryAfter}s.`));
    }
    return;
  }
  if (err instanceof GrainAuthError || err instanceof GrainConfigError) {
    write(color.red(`✗ ${err.message}`));
    return;
  }
  if (err instanceof GrainNetworkError) {
    write(color.red(`✗ ${err.message}`));
    write(color.dim("  Check your connection and --base-url."));
    return;
  }
  if (err instanceof GrainError) {
    write(color.red(`✗ ${err.message}`));
    return;
  }
  write(color.red(`✗ Unexpected error: ${err instanceof Error ? err.stack ?? err.message : String(err)}`));
}
