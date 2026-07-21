import { Readable } from "node:stream";

import {
  GrainApiError,
  GrainNetworkError,
  type RateLimitInfo,
} from "./errors.js";
import {
  CURRENT_API_VERSION,
  DEFAULT_BASE_URL,
  type CreateHookRequest,
  type GetRecordingRequest,
  type Hook,
  type HookFilter,
  type ListHooksResponse,
  type ListMeetingTypesResponse,
  type ListRecordingsRequest,
  type ListRecordingsResponse,
  type ListTeamsResponse,
  type ListUsersResponse,
  type MeetingType,
  type OAuthTokenResponse,
  type Recording,
  type RecordingInclude,
  type SuccessResponse,
  type Team,
  type TranscriptSegment,
  type TranscriptTextFormat,
  type UploadUrlRequest,
  type UploadUrlResponse,
  type User,
} from "./types.js";

export type FetchLike = typeof globalThis.fetch;

export interface DebugEvent {
  phase: "request" | "response" | "retry" | "error";
  method: string;
  url: string;
  attempt: number;
  status?: number;
  durationMs?: number;
  message?: string;
}

export interface GrainClientOptions {
  /** Bearer token (PAT, WAT, or OAuth2 access token). Required for all v2 endpoints. */
  token?: string | undefined;
  /** API domain. Defaults to https://api.grain.com. */
  baseUrl?: string | undefined;
  /** Value for the `Public-Api-Version` header. */
  apiVersion?: string | undefined;
  /** Max automatic retries on 429 / 5xx / network errors. Default 3. Set 0 to disable. */
  maxRetries?: number | undefined;
  /** Per-request timeout in ms. Default 60000. */
  timeoutMs?: number | undefined;
  /** Injectable fetch (for testing). Defaults to global fetch. */
  fetch?: FetchLike | undefined;
  /** User-Agent header value. */
  userAgent?: string | undefined;
  /** Called with structured events when debug logging is enabled. */
  onDebug?: ((event: DebugEvent) => void) | undefined;
  /** Called before sleeping on a retry (e.g. to print a "waiting" notice). */
  onRetry?: ((info: { attempt: number; delayMs: number; status?: number; reason: string }) => void) | undefined;
  /** Injectable sleep (for testing). */
  sleep?: ((ms: number) => Promise<void>) | undefined;
}

interface RequestOptions {
  method: string;
  path: string;
  query?: Record<string, string | number | boolean | undefined>;
  body?: unknown;
  /** Send Authorization header. Default true. */
  auth?: boolean;
  /** Send Public-Api-Version header. Default true. */
  version?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal | undefined;
}

const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Typed HTTP client for the Grain Public API v2.
 *
 * Handles auth headers, the required version header, JSON encoding, automatic
 * retry/backoff on rate limits and transient failures, request timeouts, and
 * cursor-based pagination.
 */
export class GrainClient {
  readonly baseUrl: string;
  readonly apiVersion: string;
  readonly maxRetries: number;
  readonly timeoutMs: number;

  private readonly token: string | undefined;
  private readonly fetchImpl: FetchLike;
  private readonly userAgent: string;
  private readonly onDebug: GrainClientOptions["onDebug"];
  private readonly onRetry: GrainClientOptions["onRetry"];
  private readonly sleep: (ms: number) => Promise<void>;

  private _lastRateLimit: RateLimitInfo | undefined;

  constructor(options: GrainClientOptions = {}) {
    this.token = options.token;
    this.baseUrl = (options.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.apiVersion = options.apiVersion ?? CURRENT_API_VERSION;
    this.maxRetries = options.maxRetries ?? 3;
    this.timeoutMs = options.timeoutMs ?? 60_000;
    this.fetchImpl = options.fetch ?? globalThis.fetch;
    this.userAgent = options.userAgent ?? "grain-cli";
    this.onDebug = options.onDebug;
    this.onRetry = options.onRetry;
    this.sleep = options.sleep ?? defaultSleep;

    if (typeof this.fetchImpl !== "function") {
      throw new GrainNetworkError(
        "global fetch is not available; upgrade to Node 18+ or pass a fetch implementation",
        undefined,
      );
    }
  }

  /** Rate-limit info parsed from the most recent response, if any. */
  get lastRateLimit(): RateLimitInfo | undefined {
    return this._lastRateLimit;
  }

  // -------------------------------------------------------------------------
  // Recordings
  // -------------------------------------------------------------------------

  listRecordings(request: ListRecordingsRequest = {}): Promise<ListRecordingsResponse> {
    return this.requestJson<ListRecordingsResponse>({
      method: "POST",
      path: "/_/public-api/v2/recordings",
      body: request,
    });
  }

  getRecording(recordingId: string, include?: RecordingInclude): Promise<Recording> {
    const body: GetRecordingRequest = include ? { include } : {};
    return this.requestJson<Recording>({
      method: "POST",
      path: `/_/public-api/v2/recordings/${encodeURIComponent(recordingId)}`,
      body,
    });
  }

  getTranscript(recordingId: string): Promise<TranscriptSegment[]> {
    return this.requestJson<TranscriptSegment[]>({
      method: "GET",
      path: `/_/public-api/v2/recordings/${encodeURIComponent(recordingId)}/transcript`,
    });
  }

  async getTranscriptText(recordingId: string, format: TranscriptTextFormat): Promise<string> {
    const res = await this.requestRaw({
      method: "GET",
      path: `/_/public-api/v2/recordings/${encodeURIComponent(recordingId)}/transcript.${format}`,
      // These endpoints return text/plain|vtt|srt; the default JSON Accept 406s.
      headers: { accept: "*/*" },
    });
    return res.text();
  }

  /**
   * Fetch the raw recording media stream (follows redirects). The caller is
   * responsible for consuming/piping `response.body`.
   */
  downloadRecording(recordingId: string, signal?: AbortSignal): Promise<Response> {
    return this.requestRaw({
      method: "GET",
      path: `/_/public-api/v2/recordings/${encodeURIComponent(recordingId)}/download`,
      // Media (video/audio) responses would 406 under an application/json Accept.
      headers: { accept: "*/*" },
      signal,
    });
  }

  createUploadUrl(request: UploadUrlRequest): Promise<UploadUrlResponse> {
    return this.requestJson<UploadUrlResponse>({
      method: "POST",
      path: "/_/public-api/v2/recordings/upload",
      body: request,
    });
  }

  updateRecording(recordingId: string, title: string): Promise<SuccessResponse> {
    return this.requestJson<SuccessResponse>({
      method: "PATCH",
      path: `/_/public-api/v2/recordings/${encodeURIComponent(recordingId)}`,
      body: { title },
    });
  }

  addTag(recordingId: string, tag: string): Promise<SuccessResponse> {
    return this.requestJson<SuccessResponse>({
      method: "PUT",
      path: `/_/public-api/v2/recordings/${encodeURIComponent(recordingId)}/tags`,
      body: { tag },
    });
  }

  removeTag(recordingId: string, tag: string): Promise<SuccessResponse> {
    return this.requestJson<SuccessResponse>({
      method: "DELETE",
      path: `/_/public-api/v2/recordings/${encodeURIComponent(recordingId)}/tags/${encodeURIComponent(tag)}`,
    });
  }

  shareToUser(recordingId: string, userId: string): Promise<SuccessResponse> {
    return this.requestJson<SuccessResponse>({
      method: "PUT",
      path: `/_/public-api/v2/recordings/${encodeURIComponent(recordingId)}/users`,
      body: { user_id: userId },
    });
  }

  unshareFromUser(recordingId: string, userId: string): Promise<SuccessResponse> {
    return this.requestJson<SuccessResponse>({
      method: "DELETE",
      path: `/_/public-api/v2/recordings/${encodeURIComponent(recordingId)}/users/${encodeURIComponent(userId)}`,
    });
  }

  shareToTeam(recordingId: string, teamId: string): Promise<SuccessResponse> {
    // The docs' example posts to `.../teams` with a `{team_id}` body (mirroring
    // share-to-user); we send both the body and rely on that form.
    return this.requestJson<SuccessResponse>({
      method: "PUT",
      path: `/_/public-api/v2/recordings/${encodeURIComponent(recordingId)}/teams`,
      body: { team_id: teamId },
    });
  }

  unshareFromTeam(recordingId: string, teamId: string): Promise<SuccessResponse> {
    return this.requestJson<SuccessResponse>({
      method: "DELETE",
      path: `/_/public-api/v2/recordings/${encodeURIComponent(recordingId)}/teams/${encodeURIComponent(teamId)}`,
    });
  }

  // -------------------------------------------------------------------------
  // Hooks
  // -------------------------------------------------------------------------

  createHook(request: CreateHookRequest): Promise<Hook> {
    return this.requestJson<Hook>({
      method: "POST",
      path: "/_/public-api/v2/hooks/create",
      body: request,
    });
  }

  listHooks(filter?: HookFilter): Promise<ListHooksResponse> {
    return this.requestJson<ListHooksResponse>({
      method: "POST",
      path: "/_/public-api/v2/hooks",
      body: filter ? { filter } : {},
    });
  }

  deleteHook(hookId: string): Promise<SuccessResponse> {
    return this.requestJson<SuccessResponse>({
      method: "DELETE",
      path: `/_/public-api/v2/hooks/${encodeURIComponent(hookId)}`,
    });
  }

  // -------------------------------------------------------------------------
  // Others
  // -------------------------------------------------------------------------

  async listUsers(): Promise<User[]> {
    const res = await this.requestJson<ListUsersResponse>({
      method: "POST",
      path: "/_/public-api/v2/users",
    });
    return res.users;
  }

  async listTeams(): Promise<Team[]> {
    const res = await this.requestJson<ListTeamsResponse>({
      method: "POST",
      path: "/_/public-api/v2/teams",
    });
    return res.teams;
  }

  async listMeetingTypes(): Promise<MeetingType[]> {
    const res = await this.requestJson<ListMeetingTypesResponse>({
      method: "POST",
      path: "/_/public-api/v2/meeting_types",
    });
    return res.meeting_types;
  }

  // -------------------------------------------------------------------------
  // OAuth2
  // -------------------------------------------------------------------------

  /** Exchange or refresh an OAuth2 token. No auth/version headers are sent. */
  oauthToken(params: Record<string, string>): Promise<OAuthTokenResponse> {
    return this.requestJson<OAuthTokenResponse>({
      method: "POST",
      path: "/_/public-api/oauth2/token",
      body: params,
      auth: false,
      version: false,
    });
  }

  // -------------------------------------------------------------------------
  // Pagination helpers
  // -------------------------------------------------------------------------

  /** Lazily iterate every recording matching a request, following cursors. */
  async *iterateRecordings(
    request: ListRecordingsRequest = {},
  ): AsyncGenerator<Recording, void, undefined> {
    let cursor = request.cursor;
    do {
      const page: ListRecordingsResponse = await this.listRecordings({ ...request, cursor });
      for (const recording of page.recordings) {
        yield recording;
      }
      cursor = page.cursor ?? undefined;
    } while (cursor);
  }

  /** Collect recordings across pages, optionally stopping after `limit` items. */
  async collectRecordings(
    request: ListRecordingsRequest = {},
    limit?: number,
  ): Promise<Recording[]> {
    const out: Recording[] = [];
    for await (const recording of this.iterateRecordings(request)) {
      out.push(recording);
      if (limit != null && out.length >= limit) break;
    }
    return out;
  }

  // -------------------------------------------------------------------------
  // Presigned upload (not on api.grain.com — target is the returned URL)
  // -------------------------------------------------------------------------

  /**
   * PUT a file body to a presigned upload URL returned by `createUploadUrl`.
   * No Grain auth/version headers are attached; the URL is pre-authorized.
   */
  async uploadToUrl(
    url: string,
    body: Readable | Uint8Array | ArrayBuffer | Blob,
    options: { contentType?: string; contentLength?: number; signal?: AbortSignal } = {},
  ): Promise<void> {
    const headers: Record<string, string> = {};
    if (options.contentType) headers["content-type"] = options.contentType;
    if (options.contentLength != null) headers["content-length"] = String(options.contentLength);

    const init: RequestInit & { duplex?: "half" } = {
      method: "PUT",
      headers,
      signal: options.signal ?? null,
    };
    if (body instanceof Readable) {
      init.body = Readable.toWeb(body) as unknown as ReadableStream;
      init.duplex = "half";
    } else {
      init.body = body as RequestInit["body"];
    }

    let res: Response;
    try {
      res = await this.fetchImpl(url, init as RequestInit);
    } catch (err) {
      throw new GrainNetworkError(`Upload PUT failed: ${describeError(err)}`, err);
    }
    if (!res.ok) {
      const errorBody = await readBody(res);
      throw new GrainApiError({
        status: res.status,
        statusText: res.statusText,
        method: "PUT",
        url,
        body: errorBody,
      });
    }
    // Drain to release the socket.
    await res.arrayBuffer().catch(() => undefined);
  }

  // -------------------------------------------------------------------------
  // Core request machinery
  // -------------------------------------------------------------------------

  private async requestJson<T>(options: RequestOptions): Promise<T> {
    const res = await this.send(options);
    if (!res.ok) throw await this.toApiError(options, res);
    if (res.status === 204) return undefined as T;
    const text = await res.text();
    if (!text) return undefined as T;
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new GrainApiError({
        status: res.status,
        statusText: res.statusText,
        method: options.method,
        url: this.baseUrl + options.path,
        body: `Expected JSON response but got: ${text.slice(0, 200)}`,
        rateLimit: this._lastRateLimit,
      });
    }
  }

  private async requestRaw(options: RequestOptions): Promise<Response> {
    const res = await this.send(options);
    if (!res.ok) throw await this.toApiError(options, res);
    return res;
  }

  private async send(options: RequestOptions): Promise<Response> {
    const url = this.buildUrl(options.path, options.query);
    const headers = this.buildHeaders(options);
    const hasBody = options.body !== undefined && options.method !== "GET" && options.method !== "HEAD";
    const bodyText = hasBody ? JSON.stringify(options.body) : undefined;

    let attempt = 0;
    // Total tries = maxRetries + 1.
    for (;;) {
      const start = Date.now();
      this.debug({ phase: "request", method: options.method, url, attempt });

      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(new Error("timeout")), this.timeoutMs);
      const onExternalAbort = () => controller.abort((options.signal as AbortSignal).reason);
      if (options.signal) {
        if (options.signal.aborted) controller.abort(options.signal.reason);
        else options.signal.addEventListener("abort", onExternalAbort, { once: true });
      }

      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method: options.method,
          headers,
          body: bodyText,
          signal: controller.signal,
        });
      } catch (err) {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onExternalAbort);
        // An abort triggered by the caller's signal is not retryable.
        if (options.signal?.aborted) throw new GrainNetworkError("Request aborted", err);
        const isTimeout = controller.signal.aborted;
        this.debug({ phase: "error", method: options.method, url, attempt, message: describeError(err) });
        if (attempt < this.maxRetries) {
          const delayMs = backoffDelay(attempt);
          this.onRetry?.({ attempt: attempt + 1, delayMs, reason: isTimeout ? "timeout" : "network error" });
          await this.sleep(delayMs);
          attempt += 1;
          continue;
        }
        throw new GrainNetworkError(
          `${isTimeout ? "Request timed out" : "Network request failed"}: ${describeError(err)}`,
          err,
        );
      } finally {
        clearTimeout(timer);
        options.signal?.removeEventListener("abort", onExternalAbort);
      }

      this._lastRateLimit = parseRateLimit(res.headers);
      this.debug({
        phase: "response",
        method: options.method,
        url,
        attempt,
        status: res.status,
        durationMs: Date.now() - start,
      });

      if (RETRYABLE_STATUS.has(res.status) && attempt < this.maxRetries) {
        const retryAfterMs = res.status === 429 ? retryAfterFromHeaders(res.headers) : undefined;
        const delayMs = retryAfterMs ?? backoffDelay(attempt);
        this.onRetry?.({
          attempt: attempt + 1,
          delayMs,
          status: res.status,
          reason: res.status === 429 ? "rate limited" : `server error ${res.status}`,
        });
        this.debug({ phase: "retry", method: options.method, url, attempt, status: res.status });
        // Discard the body before retrying to free the connection.
        await res.arrayBuffer().catch(() => undefined);
        await this.sleep(delayMs);
        attempt += 1;
        continue;
      }

      return res;
    }
  }

  private async toApiError(options: RequestOptions, res: Response): Promise<GrainApiError> {
    const body = await readBody(res);
    return new GrainApiError({
      status: res.status,
      statusText: res.statusText,
      method: options.method,
      url: this.buildUrl(options.path, options.query),
      body,
      requestId: res.headers.get("x-request-id") ?? undefined,
      retryAfter: retryAfterFromHeaders(res.headers) != null
        ? retryAfterFromHeaders(res.headers)! / 1000
        : undefined,
      rateLimit: this._lastRateLimit,
    });
  }

  private buildUrl(path: string, query?: RequestOptions["query"]): string {
    const base = path.startsWith("http") ? path : this.baseUrl + path;
    if (!query) return base;
    const params = new URLSearchParams();
    for (const [key, value] of Object.entries(query)) {
      if (value !== undefined) params.set(key, String(value));
    }
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  }

  private buildHeaders(options: RequestOptions): Record<string, string> {
    const headers: Record<string, string> = {
      accept: "application/json",
      "user-agent": this.userAgent,
      ...options.headers,
    };
    if (options.body !== undefined && options.method !== "GET" && options.method !== "HEAD") {
      headers["content-type"] = "application/json";
    }
    if (options.auth !== false) {
      if (this.token) headers["authorization"] = `Bearer ${this.token}`;
    }
    if (options.version !== false) {
      headers["public-api-version"] = this.apiVersion;
    }
    return headers;
  }

  private debug(event: DebugEvent): void {
    this.onDebug?.(event);
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function parseRateLimit(headers: Headers): RateLimitInfo {
  const limit = numericHeader(headers, "x-ratelimit-limit");
  const remaining = numericHeader(headers, "x-ratelimit-remaining");
  const retryAfterMs = retryAfterFromHeaders(headers);
  return {
    limit,
    remaining,
    retryAfter: retryAfterMs != null ? retryAfterMs / 1000 : null,
  };
}

function numericHeader(headers: Headers, name: string): number | null {
  const raw = headers.get(name);
  if (raw == null) return null;
  const value = Number(raw);
  return Number.isFinite(value) ? value : null;
}

/** Returns the Retry-After delay in milliseconds, or undefined if absent/invalid. */
function retryAfterFromHeaders(headers: Headers): number | undefined {
  const raw = headers.get("retry-after");
  if (raw == null) return undefined;
  const seconds = Number(raw);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  // HTTP-date form.
  const date = Date.parse(raw);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function backoffDelay(attempt: number): number {
  const base = 500 * 2 ** attempt;
  const jitter = Math.floor(Math.random() * 250);
  return Math.min(base + jitter, 8_000);
}

async function readBody(res: Response): Promise<unknown> {
  let text: string;
  try {
    text = await res.text();
  } catch {
    return undefined;
  }
  if (!text) return undefined;
  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("json") || /^[[{]/.test(text.trim())) {
    try {
      return JSON.parse(text);
    } catch {
      return text;
    }
  }
  return text;
}

function describeError(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
