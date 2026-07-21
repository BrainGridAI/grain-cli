import type { Command } from "commander";

import { GrainConfigError } from "../api/errors.js";
import {
  HOOK_TYPES,
  type CreateHookRequest,
  type HighlightInclude,
  type Hook,
  type HookFilter,
  type HookState,
  type HookType,
} from "../api/types.js";
import { createContext, type CliContext, type GlobalOptions } from "../context.js";
import { formatDateTime, printItem, printItems, printJson, type Column } from "../output/format.js";
import { flattenList, parseRecordingInclude } from "../util/include.js";
import { emitAction } from "./helpers.js";

function ctxOf(command: Command): CliContext {
  return createContext(command.optsWithGlobals() as GlobalOptions);
}

const hookColumns: Column<Hook>[] = [
  { header: "id", get: (h) => h.id },
  { header: "hook_type", get: (h) => h.hook_type },
  { header: "enabled", get: (h) => (h.enabled ? "yes" : "no") },
  { header: "hook_url", get: (h) => h.hook_url },
  { header: "created", get: (h) => formatDateTime(h.inserted_at) },
];

function assertHookType(value: string): HookType {
  if (!HOOK_TYPES.includes(value as HookType)) {
    throw new GrainConfigError(`Invalid hook type "${value}". One of: ${HOOK_TYPES.join(", ")}.`);
  }
  return value as HookType;
}

function buildHookInclude(
  type: HookType,
  includeTokens: string[],
): CreateHookRequest["include"] | undefined {
  const tokens = flattenList(includeTokens);
  if (tokens.length === 0) return undefined;
  if (type === "recording_added" || type === "recording_updated") {
    return parseRecordingInclude(includeTokens);
  }
  if (type === "highlight_added" || type === "highlight_updated") {
    const include: HighlightInclude = {};
    for (const token of tokens) {
      if (token === "transcript") include.transcript = true;
      else if (token === "speakers") include.speakers = true;
      else if (token === "all") {
        include.transcript = true;
        include.speakers = true;
      } else {
        throw new GrainConfigError(`Highlight hooks accept include values: transcript, speakers, all (got "${token}").`);
      }
    }
    return include;
  }
  throw new GrainConfigError(`Hook type "${type}" does not accept an --include payload.`);
}

export function registerHooksCommands(program: Command): void {
  const hooks = program
    .command("hooks")
    .aliases(["hook", "webhooks"])
    .description("Create, list and delete webhooks");

  hooks
    .command("list")
    .alias("ls")
    .description("List webhooks")
    .option("--type <hookType>", "filter by hook type")
    .option("--state <state>", "filter by state: enabled | disabled")
    .action(async (opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const filter: HookFilter = {};
      if (opts.type) filter.hook_type = assertHookType(opts.type);
      if (opts.state) {
        if (opts.state !== "enabled" && opts.state !== "disabled") {
          throw new GrainConfigError(`--state must be "enabled" or "disabled".`);
        }
        filter.state = opts.state as HookState;
      }
      const res = await ctx.client.listHooks(Object.keys(filter).length > 0 ? filter : undefined);
      printItems(res.hooks, hookColumns, { format: ctx.format, fields: ctx.fields });
    });

  hooks
    .command("create")
    .description("Create a webhook (Grain sends a reachability test on creation)")
    .requiredOption("--url <url>", "endpoint Grain will POST events to (must return 2xx)")
    .requiredOption("--type <hookType>", `event type: ${HOOK_TYPES.join(" | ")}`)
    .option("-i, --include <list>", "include payload data (recording/highlight hooks)", (v: string, p: string[]) => p.concat([v]), [])
    .action(async (opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const type = assertHookType(opts.type);
      const include = buildHookInclude(type, opts.include);
      const request: CreateHookRequest = {
        hook_url: opts.url as string,
        hook_type: type,
        ...(include ? { include } : {}),
      };
      const hook = await ctx.client.createHook(request);
      if (ctx.format === "json") {
        printJson(hook);
      } else {
        printItem(hook as unknown as Record<string, unknown>, hookColumns as never, {
          format: ctx.format,
          fields: ctx.fields,
        });
      }
    });

  hooks
    .command("delete <hookId>")
    .aliases(["rm", "remove"])
    .description("Delete a webhook")
    .action(async (hookId: string, _opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const res = await ctx.client.deleteHook(hookId);
      emitAction(ctx, res, `deleted hook ${hookId}`);
    });
}
