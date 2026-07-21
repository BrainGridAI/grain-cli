import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

import { GrainConfigError } from "../api/errors.js";
import { CURRENT_API_VERSION, DEFAULT_BASE_URL } from "../api/types.js";

export type TokenType = "pat" | "wat" | "oauth";

export interface ProfileConfig {
  token?: string;
  token_type?: TokenType;
  refresh_token?: string;
  /** Epoch milliseconds at which `token` expires (OAuth only). */
  expires_at?: number;
  client_id?: string;
  client_secret?: string;
  redirect_uri?: string;
  base_url?: string;
  api_version?: string;
}

export interface StoredConfig {
  version: 1;
  active_profile?: string;
  base_url?: string;
  api_version?: string;
  profiles: Record<string, ProfileConfig>;
}

export const DEFAULT_PROFILE = "default";

export function configDir(): string {
  const override = process.env.GRAIN_CONFIG_DIR;
  if (override && override.trim()) return override;
  const xdg = process.env.XDG_CONFIG_HOME;
  if (xdg && xdg.trim()) return join(xdg, "grain");
  return join(homedir(), ".config", "grain");
}

export function configPath(): string {
  return join(configDir(), "config.json");
}

export function emptyConfig(): StoredConfig {
  return { version: 1, profiles: {} };
}

export function loadConfig(): StoredConfig {
  const path = configPath();
  if (!existsSync(path)) return emptyConfig();
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (err) {
    throw new GrainConfigError(`Failed to read config at ${path}: ${(err as Error).message}`);
  }
  if (!raw.trim()) return emptyConfig();
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    throw new GrainConfigError(`Config at ${path} is not valid JSON: ${(err as Error).message}`);
  }
  const config = parsed as Partial<StoredConfig>;
  return {
    version: 1,
    active_profile: config.active_profile,
    base_url: config.base_url,
    api_version: config.api_version,
    profiles: config.profiles ?? {},
  };
}

export function saveConfig(config: StoredConfig): void {
  const dir = configDir();
  const path = configPath();
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  const tmp = join(dirname(path), `.config.${process.pid}.tmp`);
  const serialized = `${JSON.stringify(config, null, 2)}\n`;
  writeFileSync(tmp, serialized, { mode: 0o600 });
  renameSync(tmp, path);
  try {
    chmodSync(path, 0o600);
  } catch {
    // Best-effort on platforms without POSIX permissions.
  }
}

export function getProfile(config: StoredConfig, name: string): ProfileConfig | undefined {
  return config.profiles[name];
}

export function upsertProfile(
  config: StoredConfig,
  name: string,
  patch: Partial<ProfileConfig>,
): StoredConfig {
  const existing = config.profiles[name] ?? {};
  const merged: ProfileConfig = { ...existing };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined) {
      delete (merged as Record<string, unknown>)[key];
    } else {
      (merged as Record<string, unknown>)[key] = value;
    }
  }
  return {
    ...config,
    profiles: { ...config.profiles, [name]: merged },
  };
}

export function deleteProfile(config: StoredConfig, name: string): StoredConfig {
  const profiles = { ...config.profiles };
  delete profiles[name];
  const next: StoredConfig = { ...config, profiles };
  if (config.active_profile === name) delete next.active_profile;
  return next;
}

// ---------------------------------------------------------------------------
// Effective settings resolution (flags > env > profile > global config > default)
// ---------------------------------------------------------------------------

export interface ResolveInput {
  token?: string | undefined;
  baseUrl?: string | undefined;
  apiVersion?: string | undefined;
  profile?: string | undefined;
  /** Pre-loaded config; loaded on demand when omitted. */
  config?: StoredConfig;
}

export type TokenSource = "flag" | "env" | "profile" | "none";

export interface ResolvedSettings {
  token: string | undefined;
  tokenSource: TokenSource;
  baseUrl: string;
  apiVersion: string;
  profileName: string;
  profile: ProfileConfig | undefined;
  config: StoredConfig;
}

export function resolveSettings(input: ResolveInput = {}): ResolvedSettings {
  const config = input.config ?? loadConfig();
  const profileName =
    input.profile ??
    process.env.GRAIN_PROFILE ??
    config.active_profile ??
    DEFAULT_PROFILE;
  const profile = config.profiles[profileName];

  const envToken = process.env.GRAIN_API_TOKEN?.trim() || undefined;

  let token: string | undefined;
  let tokenSource: TokenSource = "none";
  if (input.token) {
    token = input.token;
    tokenSource = "flag";
  } else if (envToken) {
    token = envToken;
    tokenSource = "env";
  } else if (profile?.token) {
    token = profile.token;
    tokenSource = "profile";
  }

  const baseUrl =
    input.baseUrl ??
    process.env.GRAIN_BASE_URL?.trim() ??
    profile?.base_url ??
    config.base_url ??
    DEFAULT_BASE_URL;

  const apiVersion =
    input.apiVersion ??
    process.env.GRAIN_API_VERSION?.trim() ??
    profile?.api_version ??
    config.api_version ??
    CURRENT_API_VERSION;

  return { token, tokenSource, baseUrl, apiVersion, profileName, profile, config };
}
