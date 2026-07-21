import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

import { GrainAuthError } from "../api/errors.js";
import { AUTHORIZE_URL } from "../api/types.js";

export interface PkcePair {
  verifier: string;
  challenge: string;
  method: "S256";
}

/** Generate a PKCE verifier/challenge pair (RFC 7636, S256). */
export function generatePkce(): PkcePair {
  const verifier = base64url(randomBytes(32)); // 43 chars, within 43-128 range
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge, method: "S256" };
}

export function randomState(): string {
  return base64url(randomBytes(16));
}

export interface AuthorizeUrlParams {
  clientId: string;
  redirectUri: string;
  challenge: string;
  state?: string;
  authorizeUrl?: string;
  extraParams?: Record<string, string>;
}

export function buildAuthorizeUrl(params: AuthorizeUrlParams): string {
  const url = new URL(params.authorizeUrl ?? AUTHORIZE_URL);
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("code_challenge", params.challenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (params.state) url.searchParams.set("state", params.state);
  for (const [key, value] of Object.entries(params.extraParams ?? {})) {
    url.searchParams.set(key, value);
  }
  return url.toString();
}

export interface LoopbackOptions {
  redirectUri: string;
  authorizeUrl: string;
  state?: string;
  timeoutMs?: number;
  /** Called with the authorize URL so the caller can print it before opening. */
  onAuthorizeUrl?: (url: string) => void;
  /** Called once the callback server is bound, with the actual port. */
  onListening?: (port: number) => void;
  openBrowser?: boolean;
}

export interface LoopbackResult {
  code: string;
  state?: string;
}

/**
 * Run the loopback half of the OAuth2 Authorization Code flow: start a local
 * HTTP server on the redirect URI's host/port, open the browser to the
 * authorize URL, and resolve once Grain redirects back with a `code`.
 */
export function loopbackLogin(options: LoopbackOptions): Promise<LoopbackResult> {
  const redirect = new URL(options.redirectUri);
  if (!isLoopbackHost(redirect.hostname)) {
    throw new GrainAuthError(
      `Loopback login requires a localhost redirect URI, got ${redirect.origin}. ` +
        "Pass --redirect-uri http://localhost:PORT/callback (registered with your client).",
    );
  }
  const timeoutMs = options.timeoutMs ?? 5 * 60_000;
  const expectedPath = redirect.pathname || "/";

  return new Promise<LoopbackResult>((resolve, reject) => {
    let settled = false;
    const server = createServer((req, res) => {
      const requestUrl = new URL(req.url ?? "/", `http://${redirect.host}`);
      if (requestUrl.pathname !== expectedPath) {
        res.writeHead(404, { "content-type": "text/plain" });
        res.end("Not found");
        return;
      }

      const error = requestUrl.searchParams.get("error");
      const code = requestUrl.searchParams.get("code");
      const returnedState = requestUrl.searchParams.get("state") ?? undefined;

      if (error) {
        respondHtml(res, 400, "Authorization failed", `Grain returned: ${escapeHtml(error)}`);
        finish(() => reject(new GrainAuthError(`Authorization failed: ${error}`)));
        return;
      }
      if (!code) {
        res.writeHead(400, { "content-type": "text/plain" });
        res.end("Missing code");
        return;
      }
      if (options.state && returnedState !== options.state) {
        respondHtml(res, 400, "Authorization failed", "State mismatch (possible CSRF).");
        finish(() => reject(new GrainAuthError("OAuth state mismatch (possible CSRF).")));
        return;
      }

      respondHtml(
        res,
        200,
        "Grain CLI — authorized",
        "You're all set. You can close this tab and return to your terminal.",
      );
      finish(() => resolve({ code, state: returnedState }));
    });

    const timer = setTimeout(() => {
      finish(() => reject(new GrainAuthError(`Timed out waiting for authorization after ${Math.round(timeoutMs / 1000)}s.`)));
    }, timeoutMs);
    timer.unref?.();

    server.on("error", (err) => {
      finish(() => reject(new GrainAuthError(`Failed to start callback server: ${err.message}`)));
    });

    const port = redirect.port ? Number(redirect.port) : 80;
    server.listen(port, redirect.hostname, () => {
      const actualPort = (server.address() as AddressInfo | null)?.port ?? port;
      options.onListening?.(actualPort);

      const authorizeUrl = options.authorizeUrl;
      options.onAuthorizeUrl?.(authorizeUrl);
      if (options.openBrowser !== false) openBrowser(authorizeUrl);
    });

    function finish(action: () => void): void {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      server.close();
      action();
    }
  });
}

/** Best-effort open of a URL in the user's default browser. */
export function openBrowser(url: string): void {
  let command: string;
  let args: string[];
  switch (process.platform) {
    case "darwin":
      command = "open";
      args = [url];
      break;
    case "win32":
      command = "cmd";
      args = ["/c", "start", "", url];
      break;
    default:
      command = "xdg-open";
      args = [url];
      break;
  }
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => {
      /* Ignore — the caller also prints the URL as a fallback. */
    });
    child.unref();
  } catch {
    /* Ignore. */
  }
}

// ---------------------------------------------------------------------------
// Token exchange bodies (used with GrainClient.oauthToken)
// ---------------------------------------------------------------------------

export interface ExchangeCodeParams {
  clientId: string;
  clientSecret?: string | undefined;
  code: string;
  codeVerifier: string;
  redirectUri?: string | undefined;
}

export function exchangeCodeBody(params: ExchangeCodeParams): Record<string, string> {
  const body: Record<string, string> = {
    grant_type: "authorization_code",
    code: params.code,
    client_id: params.clientId,
    code_verifier: params.codeVerifier,
  };
  if (params.clientSecret) body.client_secret = params.clientSecret;
  if (params.redirectUri) body.redirect_uri = params.redirectUri;
  return body;
}

export interface RefreshTokenParams {
  clientId: string;
  clientSecret?: string | undefined;
  refreshToken: string;
}

export function refreshTokenBody(params: RefreshTokenParams): Record<string, string> {
  const body: Record<string, string> = {
    grant_type: "refresh_token",
    refresh_token: params.refreshToken,
    client_id: params.clientId,
  };
  if (params.clientSecret) body.client_secret = params.clientSecret;
  return body;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function base64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function respondHtml(
  res: import("node:http").ServerResponse,
  status: number,
  title: string,
  body: string,
): void {
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,sans-serif;max-width:32rem;margin:6rem auto;padding:0 1.5rem;color:#1a1a1a}
h1{font-size:1.25rem}p{color:#555;line-height:1.5}</style></head>
<body><h1>${escapeHtml(title)}</h1><p>${body}</p></body></html>`;
  res.writeHead(status, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
}

function escapeHtml(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
