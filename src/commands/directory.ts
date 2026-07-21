import type { Command } from "commander";

import type { MeetingType, Team, User } from "../api/types.js";
import { createContext, type CliContext, type GlobalOptions } from "../context.js";
import { printItems, type Column } from "../output/format.js";

function ctxOf(command: Command): CliContext {
  return createContext(command.optsWithGlobals() as GlobalOptions);
}

const userColumns: Column<User>[] = [
  { header: "id", get: (u) => u.id },
  { header: "name", get: (u) => u.name },
  { header: "email", get: (u) => u.email },
];

const teamColumns: Column<Team>[] = [
  { header: "id", get: (t) => t.id },
  { header: "name", get: (t) => t.name },
];

const meetingTypeColumns: Column<MeetingType>[] = [
  { header: "id", get: (m) => m.id },
  { header: "name", get: (m) => m.name },
  { header: "scope", get: (m) => m.scope },
];

/** Register `users`, `teams` and `meeting-types` list commands. */
export function registerDirectoryCommands(program: Command): void {
  const users = program
    .command("users")
    .aliases(["user"])
    .description("Workspace users");
  users
    .command("list", { isDefault: true })
    .alias("ls")
    .description("List users")
    .action(async (_opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const items = await ctx.client.listUsers();
      printItems(items, userColumns, { format: ctx.format, fields: ctx.fields });
    });

  const teams = program
    .command("teams")
    .aliases(["team"])
    .description("Workspace teams");
  teams
    .command("list", { isDefault: true })
    .alias("ls")
    .description("List teams")
    .action(async (_opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const items = await ctx.client.listTeams();
      printItems(items, teamColumns, { format: ctx.format, fields: ctx.fields });
    });

  const meetingTypes = program
    .command("meeting-types")
    .aliases(["meeting-type", "mt"])
    .description("Workspace meeting types");
  meetingTypes
    .command("list", { isDefault: true })
    .alias("ls")
    .description("List meeting types")
    .action(async (_opts, command: Command) => {
      const ctx = ctxOf(command);
      ctx.requireToken();
      const items = await ctx.client.listMeetingTypes();
      printItems(items, meetingTypeColumns, { format: ctx.format, fields: ctx.fields });
    });
}
