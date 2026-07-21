import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  configPath,
  deleteProfile,
  emptyConfig,
  loadConfig,
  resolveSettings,
  saveConfig,
  upsertProfile,
} from "../src/config/config.js";

let dir: string;
const savedEnv = { ...process.env };

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "grain-cfg-"));
  process.env.GRAIN_CONFIG_DIR = dir;
  delete process.env.GRAIN_API_TOKEN;
  delete process.env.GRAIN_PROFILE;
  delete process.env.GRAIN_BASE_URL;
  delete process.env.GRAIN_API_VERSION;
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
  process.env = { ...savedEnv };
});

describe("config persistence", () => {
  it("round-trips profiles through disk", () => {
    const cfg = upsertProfile(emptyConfig(), "work", { token: "abc", token_type: "wat" });
    saveConfig(cfg);
    expect(configPath()).toBe(join(dir, "config.json"));
    const loaded = loadConfig();
    expect(loaded.profiles.work).toEqual({ token: "abc", token_type: "wat" });
  });

  it("upsert merges and can clear keys with undefined", () => {
    let cfg = upsertProfile(emptyConfig(), "p", { token: "abc", refresh_token: "r" });
    cfg = upsertProfile(cfg, "p", { token: undefined });
    expect(cfg.profiles.p).toEqual({ refresh_token: "r" });
  });

  it("deletes a profile and clears active pointer", () => {
    let cfg = upsertProfile(emptyConfig(), "p", { token: "abc" });
    cfg.active_profile = "p";
    cfg = deleteProfile(cfg, "p");
    expect(cfg.profiles.p).toBeUndefined();
    expect(cfg.active_profile).toBeUndefined();
  });
});

describe("resolveSettings precedence", () => {
  it("prefers the flag token over env and profile", () => {
    process.env.GRAIN_API_TOKEN = "env-token";
    const cfg = upsertProfile(emptyConfig(), "default", { token: "profile-token" });
    saveConfig(cfg);
    const s = resolveSettings({ token: "flag-token" });
    expect(s.token).toBe("flag-token");
    expect(s.tokenSource).toBe("flag");
  });

  it("falls back to env, then profile", () => {
    const cfg = upsertProfile(emptyConfig(), "default", { token: "profile-token" });
    saveConfig(cfg);
    process.env.GRAIN_API_TOKEN = "env-token";
    expect(resolveSettings().tokenSource).toBe("env");
    delete process.env.GRAIN_API_TOKEN;
    const s = resolveSettings();
    expect(s.token).toBe("profile-token");
    expect(s.tokenSource).toBe("profile");
  });

  it("uses default base url and api version when unset", () => {
    const s = resolveSettings();
    expect(s.baseUrl).toBe("https://api.grain.com");
    expect(s.apiVersion).toBe("2025-10-31");
  });

  it("honors profile-specific base url", () => {
    const cfg = upsertProfile(emptyConfig(), "eu", { base_url: "https://eu.grain.com" });
    cfg.active_profile = "eu";
    saveConfig(cfg);
    expect(resolveSettings().baseUrl).toBe("https://eu.grain.com");
  });
});
