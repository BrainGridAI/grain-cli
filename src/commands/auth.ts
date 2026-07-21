import type { Command } from "commander";

import { GrainAuthError, GrainConfigError } from "../api/errors.js";
import { GrainClient } from "../api/client.js";
import { DEFAULT_BASE_URL } from "../api/types.js";
import {
  DEFAULT_PROFILE,
  deleteProfile,
  loadConfig,
  resolveSettings,
  saveConfig,
  upsertProfile,
  type ProfileConfig,
  type TokenType,
} from "../config/config.js";
import { createContext, type CliContext, type GlobalOptions } from "../context.js";
import { buildAuthorizeUrl, exchangeCodeBody, generatePkce, loopbackLogin, randomState, refreshTokenBody } from "../auth/oauth.js";
import { color } from "../output/color.js";
import { printJson, writeOut } from "../output/format.js";

const REFRESH_SKEW_MS = 60_000;

function ctxOf(command: Command): CliContext {
  return createContext(command.optsWithGlobals() as GlobalOptions);
}

function globalsOf(command: Command): GlobalOptions {
  return command.optsWithGlobals() as GlobalOptions;
}

function activeProfileName(globals: GlobalOptions): string {
  return globals.profile ?? process.env.GRAIN_PROFILE ?? loadConfig().active_profile ?? DEFAULT_PROFILE;
}

export function maskToken(token: string): string {
  if (token.length <= 8) return "•".repeat(token.length);
  return `${token.slice(0, 4)}…${token.slice(-4)}`;
}

export function registerAuthCommands(program: Command): void {
  const auth = program.command("auth").description("Manage authentication and profiles");

  // --- login ---
  auth
    .command("login")
    .description("Store an API token, or run the OAuth2 login flow")
    .option("--token <token>", "Personal or Workspace Access Token to store")
    .option("--type <type>", "token type when storing: pat | wat", "pat")
    .option("--oauth", "run the OAuth2 Authorization Code + PKCE flow")
    .option("--client-id <id>", "OAuth2 client id")
    .option("--client-secret <secret>", "OAuth2 client secret (server-side apps)")
    .option("--redirect-uri <uri>", "OAuth2 redirect URI (localhost)", "http://localhost:8976/callback")
    .option("--authorize-url <url>", "override the authorize endpoint")
    .option("--no-open", "do not open the browser automatically")
    .option("--no-verify", "skip the post-login verification call")
    .option("--set-default", "make this the active profile")
    .action(async (opts, command: Command) => {
      const globals = globalsOf(command);
      const profileName = activeProfileName(globals);

      if (opts.oauth) {
        await oauthLogin(profileName, opts, globals);
      } else {
        await tokenLogin(profileName, opts, command);
      }

      if (opts.setDefault) {
        const config = loadConfig();
        config.active_profile = profileName;
        saveConfig(config);
      }
    });

  // --- status ---
  auth
    .command("status")
    .description("Show the resolved authentication for the active profile")
    .action(async (_opts, command: Command) => {
      const ctx = ctxOf(command);
      const s = ctx.settings;
      const profile = s.profile;
      if (ctx.format === "json") {
        printJson({
          profile: s.profileName,
          authenticated: Boolean(s.token),
          token_source: s.tokenSource,
          token_type: profile?.token_type ?? null,
          token_preview: s.token ? maskToken(s.token) : null,
          base_url: s.baseUrl,
          api_version: s.apiVersion,
          expires_at: profile?.expires_at ?? null,
          expired: isExpired(profile),
        });
        return;
      }
      const lines = [
        `${color.bold("Profile")}      ${s.profileName}`,
        `${color.bold("Authenticated")} ${s.token ? color.green("yes") : color.red("no")}`,
        `${color.bold("Token source")} ${s.tokenSource}`,
      ];
      if (profile?.token_type) lines.push(`${color.bold("Token type")}   ${profile.token_type}`);
      if (s.token) lines.push(`${color.bold("Token")}        ${maskToken(s.token)}`);
      lines.push(`${color.bold("Base URL")}     ${s.baseUrl}`);
      lines.push(`${color.bold("API version")}  ${s.apiVersion}`);
      if (profile?.expires_at) {
        const when = new Date(profile.expires_at).toISOString();
        lines.push(`${color.bold("Expires")}      ${when}${isExpired(profile) ? color.red(" (expired)") : ""}`);
      }
      writeOut(lines.join("\n"));
    });

  // --- token (print resolved token, refreshing if needed) ---
  auth
    .command("token")
    .description("Print the resolved access token (refreshes expired OAuth tokens)")
    .action(async (_opts, command: Command) => {
      const globals = globalsOf(command);
      const profileName = activeProfileName(globals);
      await refreshActiveProfileIfNeeded(globals);
      const settings = resolveSettings({
        token: globals.token,
        baseUrl: globals.baseUrl,
        apiVersion: globals.apiVersion,
        profile: profileName,
      });
      if (!settings.token) throw new GrainAuthError("No token available for this profile.");
      process.stdout.write(`${settings.token}\n`);
    });

  // --- refresh ---
  auth
    .command("refresh")
    .description("Force-refresh the active profile's OAuth token")
    .action(async (_opts, command: Command) => {
      const globals = globalsOf(command);
      const profileName = activeProfileName(globals);
      const config = loadConfig();
      const profile = config.profiles[profileName];
      if (!profile?.refresh_token || !profile.client_id) {
        throw new GrainConfigError(`Profile "${profileName}" has no OAuth refresh token / client id to refresh.`);
      }
      const updated = await doRefresh(profileName, profile, globals);
      writeOut(color.green(`✓ refreshed token for profile "${profileName}"`));
      if (updated.expires_at) writeOut(color.dim(`  expires ${new Date(updated.expires_at).toISOString()}`));
    });

  // --- logout ---
  auth
    .command("logout")
    .description("Remove stored credentials from the active profile")
    .option("--all", "delete the entire profile, not just credentials")
    .action(async (opts, command: Command) => {
      const globals = globalsOf(command);
      const profileName = activeProfileName(globals);
      let config = loadConfig();
      if (!config.profiles[profileName]) {
        writeOut(color.dim(`Profile "${profileName}" has no stored credentials.`));
        return;
      }
      if (opts.all) {
        config = deleteProfile(config, profileName);
      } else {
        config = upsertProfile(config, profileName, {
          token: undefined,
          token_type: undefined,
          refresh_token: undefined,
          expires_at: undefined,
          client_secret: undefined,
        });
      }
      saveConfig(config);
      writeOut(color.green(`✓ logged out of profile "${profileName}"`));
    });
}

// ---------------------------------------------------------------------------
// Login implementations
// ---------------------------------------------------------------------------

async function tokenLogin(profileName: string, opts: Record<string, unknown>, command: Command): Promise<void> {
  const type = String(opts.type ?? "pat").toLowerCase();
  if (type !== "pat" && type !== "wat") {
    throw new GrainConfigError(`--type must be "pat" or "wat" (got "${opts.type}").`);
  }
  let token = opts.token as string | undefined;
  if (!token) token = await readTokenFromStdinOrPrompt();
  token = token.trim();
  if (!token) throw new GrainConfigError("No token provided.");

  const config = loadConfig();
  const patch: Partial<ProfileConfig> = {
    token,
    token_type: type as TokenType,
    refresh_token: undefined,
    expires_at: undefined,
  };
  const next = upsertProfile(config, profileName, patch);
  if (!next.active_profile) next.active_profile = profileName;
  saveConfig(next);

  const globals = command.optsWithGlobals() as GlobalOptions;
  if (opts.verify !== false) {
    await verifyToken(token, globals);
  }
  writeOut(color.green(`✓ stored ${type.toUpperCase()} for profile "${profileName}" (${maskToken(token)})`));
}

async function oauthLogin(profileName: string, opts: Record<string, unknown>, globals: GlobalOptions): Promise<void> {
  const clientId = opts.clientId as string | undefined;
  if (!clientId) throw new GrainConfigError("--client-id is required for --oauth login.");
  const redirectUri = (opts.redirectUri as string) ?? "http://localhost:8976/callback";
  const pkce = generatePkce();
  const state = randomState();
  const authorizeUrl = buildAuthorizeUrl({
    clientId,
    redirectUri,
    challenge: pkce.challenge,
    state,
    ...(opts.authorizeUrl ? { authorizeUrl: opts.authorizeUrl as string } : {}),
  });

  writeOut(color.dim("Opening your browser to authorize with Grain…"));
  writeOut(color.dim(`If it doesn't open, visit:\n  ${authorizeUrl}\n`));

  const { code } = await loopbackLogin({
    redirectUri,
    authorizeUrl,
    state,
    openBrowser: opts.open !== false,
  });

  const baseUrl = globals.baseUrl ?? process.env.GRAIN_BASE_URL ?? DEFAULT_BASE_URL;
  const client = new GrainClient({ baseUrl });
  const tokenResponse = await client.oauthToken(
    exchangeCodeBody({
      clientId,
      clientSecret: opts.clientSecret as string | undefined,
      code,
      codeVerifier: pkce.verifier,
      redirectUri,
    }),
  );

  const patch: Partial<ProfileConfig> = {
    token: tokenResponse.access_token,
    token_type: "oauth",
    refresh_token: tokenResponse.refresh_token,
    expires_at: tokenResponse.expires_in ? Date.now() + tokenResponse.expires_in * 1000 : undefined,
    client_id: clientId,
    client_secret: opts.clientSecret as string | undefined,
    redirect_uri: redirectUri,
  };
  const config = loadConfig();
  const next = upsertProfile(config, profileName, patch);
  if (!next.active_profile) next.active_profile = profileName;
  saveConfig(next);

  if (opts.verify !== false) await verifyToken(tokenResponse.access_token, globals);
  writeOut(color.green(`✓ OAuth login complete for profile "${profileName}"`));
}

async function verifyToken(token: string, globals: GlobalOptions): Promise<void> {
  const baseUrl = globals.baseUrl ?? process.env.GRAIN_BASE_URL ?? DEFAULT_BASE_URL;
  const client = new GrainClient({ token, baseUrl, maxRetries: 1 });
  try {
    await client.listTeams();
  } catch (err) {
    writeOut(color.yellow(`⚠ token stored, but verification call failed: ${(err as Error).message}`));
  }
}

// ---------------------------------------------------------------------------
// OAuth refresh (used by preAction hook and `auth refresh`)
// ---------------------------------------------------------------------------

function isExpired(profile: ProfileConfig | undefined): boolean {
  if (!profile?.expires_at) return false;
  return Date.now() >= profile.expires_at - REFRESH_SKEW_MS;
}

/**
 * If the active profile holds an expired OAuth token with refresh credentials,
 * refresh it and persist the new token so the subsequent command can use it.
 */
export async function refreshActiveProfileIfNeeded(globals: GlobalOptions): Promise<void> {
  // Explicit token / env token always wins; don't touch stored profiles.
  if (globals.token || process.env.GRAIN_API_TOKEN) return;
  const profileName = activeProfileName(globals);
  const config = loadConfig();
  const profile = config.profiles[profileName];
  if (!profile || profile.token_type !== "oauth") return;
  if (!isExpired(profile) || !profile.refresh_token || !profile.client_id) return;
  try {
    await doRefresh(profileName, profile, globals);
  } catch {
    // Leave the (expired) token in place; the command will surface a clear 401.
  }
}

async function doRefresh(
  profileName: string,
  profile: ProfileConfig,
  globals: GlobalOptions,
): Promise<ProfileConfig> {
  const baseUrl = globals.baseUrl ?? process.env.GRAIN_BASE_URL ?? profile.base_url ?? DEFAULT_BASE_URL;
  const client = new GrainClient({ baseUrl });
  const res = await client.oauthToken(
    refreshTokenBody({
      clientId: profile.client_id!,
      clientSecret: profile.client_secret,
      refreshToken: profile.refresh_token!,
    }),
  );
  const patch: Partial<ProfileConfig> = {
    token: res.access_token,
    refresh_token: res.refresh_token ?? profile.refresh_token,
    expires_at: res.expires_in ? Date.now() + res.expires_in * 1000 : undefined,
  };
  const config = loadConfig();
  const next = upsertProfile(config, profileName, patch);
  saveConfig(next);
  return next.profiles[profileName]!;
}

// ---------------------------------------------------------------------------
// Secret input
// ---------------------------------------------------------------------------

async function readTokenFromStdinOrPrompt(): Promise<string> {
  if (!process.stdin.isTTY) {
    // Read piped token from stdin.
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
    return Buffer.concat(chunks).toString("utf8").trim();
  }
  return promptSecret("Paste your Grain API token: ");
}

function promptSecret(question: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    stdout.write(question);
    const wasRaw = stdin.isRaw;
    stdin.setRawMode?.(true);
    stdin.resume();
    let input = "";
    const onData = (chunk: Buffer): void => {
      const s = chunk.toString("utf8");
      for (const ch of s) {
        const code = ch.charCodeAt(0);
        if (ch === "\r" || ch === "\n") {
          cleanup();
          stdout.write("\n");
          resolve(input);
          return;
        }
        if (code === 3) {
          // Ctrl-C
          cleanup();
          reject(new GrainConfigError("Cancelled."));
          return;
        }
        if (code === 127 || code === 8) {
          // Backspace / Delete
          input = input.slice(0, -1);
        } else if (code >= 32) {
          input += ch;
        }
      }
    };
    function cleanup(): void {
      stdin.setRawMode?.(wasRaw ?? false);
      stdin.pause();
      stdin.removeListener("data", onData);
    }
    stdin.on("data", onData);
  });
}
