import { describe, expect, it } from "vitest";

import { GrainAuthError } from "../src/api/errors.js";
import { loopbackLogin } from "../src/auth/oauth.js";

function deferred<T>(): { promise: Promise<T>; resolve: (v: T) => void } {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
}

function startLogin(state: string) {
  const portReady = deferred<number>();
  const login = loopbackLogin({
    redirectUri: "http://localhost:0/callback",
    authorizeUrl: "http://example.test/authorize",
    state,
    openBrowser: false,
    onListening: (p) => portReady.resolve(p),
  });
  // Swallow late rejections so unhandled-rejection warnings don't leak between cases.
  login.catch(() => undefined);
  return { login, portReady };
}

describe("loopbackLogin", () => {
  it("rejects a non-loopback redirect URI synchronously", () => {
    expect(() =>
      loopbackLogin({ redirectUri: "https://evil.example/cb", authorizeUrl: "http://x/authorize" }),
    ).toThrow(GrainAuthError);
  });

  it("resolves with the code on a valid callback (and 404s unknown paths)", async () => {
    const { login, portReady } = startLogin("st");
    const port = await portReady.promise;

    const notFound = await fetch(`http://localhost:${port}/nope`);
    expect(notFound.status).toBe(404);

    const ok = await fetch(`http://localhost:${port}/callback?code=CODE123&state=st`);
    expect(ok.status).toBe(200);

    await expect(login).resolves.toEqual({ code: "CODE123", state: "st" });
  });

  it("rejects on a state mismatch", async () => {
    const { login, portReady } = startLogin("expected");
    const port = await portReady.promise;
    const res = await fetch(`http://localhost:${port}/callback?code=X&state=wrong`);
    expect(res.status).toBe(400);
    await expect(login).rejects.toBeInstanceOf(GrainAuthError);
  });

  it("rejects when the provider returns an error", async () => {
    const { login, portReady } = startLogin("st");
    const port = await portReady.promise;
    const res = await fetch(`http://localhost:${port}/callback?error=access_denied`);
    expect(res.status).toBe(400);
    await expect(login).rejects.toThrow(/access_denied/);
  });
});
