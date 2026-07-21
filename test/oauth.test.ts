import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  buildAuthorizeUrl,
  exchangeCodeBody,
  generatePkce,
  refreshTokenBody,
} from "../src/auth/oauth.js";

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

describe("PKCE", () => {
  it("derives an S256 challenge from the verifier", () => {
    const pkce = generatePkce();
    expect(pkce.method).toBe("S256");
    expect(pkce.verifier.length).toBeGreaterThanOrEqual(43);
    const expected = base64url(createHash("sha256").update(pkce.verifier).digest());
    expect(pkce.challenge).toBe(expected);
    expect(pkce.challenge).not.toMatch(/[+/=]/);
  });

  it("produces unique verifiers", () => {
    expect(generatePkce().verifier).not.toBe(generatePkce().verifier);
  });
});

describe("buildAuthorizeUrl", () => {
  it("includes the required query params", () => {
    const url = new URL(
      buildAuthorizeUrl({
        clientId: "abc",
        redirectUri: "http://localhost:8976/callback",
        challenge: "chal",
        state: "st",
      }),
    );
    expect(url.origin + url.pathname).toBe("https://grain.com/_/public-api/oauth2/authorize");
    expect(url.searchParams.get("client_id")).toBe("abc");
    expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:8976/callback");
    expect(url.searchParams.get("response_type")).toBe("code");
    expect(url.searchParams.get("code_challenge")).toBe("chal");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe("st");
  });
});

describe("token bodies", () => {
  it("builds an authorization_code body with verifier", () => {
    expect(
      exchangeCodeBody({ clientId: "c", code: "code", codeVerifier: "v", redirectUri: "http://x/cb" }),
    ).toEqual({
      grant_type: "authorization_code",
      code: "code",
      client_id: "c",
      code_verifier: "v",
      redirect_uri: "http://x/cb",
    });
  });

  it("omits client_secret when not provided", () => {
    const body = refreshTokenBody({ clientId: "c", refreshToken: "r" });
    expect(body).toEqual({ grant_type: "refresh_token", refresh_token: "r", client_id: "c" });
    expect(body.client_secret).toBeUndefined();
  });
});
