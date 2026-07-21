/** Base class for every error the CLI raises intentionally. */
export class GrainError extends Error {
  constructor(message: string) {
    super(message);
    this.name = new.target.name;
  }
}

/** Raised for local configuration / usage problems (bad flags, missing token, etc.). */
export class GrainConfigError extends GrainError {}

/** Raised when authentication material is missing or unusable before a request. */
export class GrainAuthError extends GrainError {}

export interface GrainApiErrorInit {
  status: number;
  statusText: string;
  method: string;
  url: string;
  body?: unknown;
  requestId?: string | undefined;
  retryAfter?: number | undefined;
  rateLimit?: RateLimitInfo | undefined;
}

export interface RateLimitInfo {
  limit: number | null;
  remaining: number | null;
  retryAfter: number | null;
}

/** Raised when the Grain API returns a non-2xx response. */
export class GrainApiError extends GrainError {
  readonly status: number;
  readonly statusText: string;
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
  readonly requestId: string | undefined;
  readonly retryAfter: number | undefined;
  readonly rateLimit: RateLimitInfo | undefined;

  constructor(init: GrainApiErrorInit) {
    super(GrainApiError.format(init));
    this.status = init.status;
    this.statusText = init.statusText;
    this.method = init.method;
    this.url = init.url;
    this.body = init.body;
    this.requestId = init.requestId;
    this.retryAfter = init.retryAfter;
    this.rateLimit = init.rateLimit;
  }

  get isRateLimit(): boolean {
    return this.status === 429;
  }

  get isAuth(): boolean {
    return this.status === 401 || this.status === 403;
  }

  get isNotFound(): boolean {
    return this.status === 404;
  }

  private static format(init: GrainApiErrorInit): string {
    const detail = extractMessage(init.body);
    const base = `Grain API error ${init.status} ${init.statusText} on ${init.method} ${redactUrl(init.url)}`;
    return detail ? `${base}: ${detail}` : base;
  }
}

/** Raised when a request fails at the network layer (DNS, timeout, connection reset). */
export class GrainNetworkError extends GrainError {
  override readonly cause: unknown;
  constructor(message: string, cause: unknown) {
    super(message);
    this.cause = cause;
  }
}

/** Pull a human-readable message out of an arbitrary error body. */
export function extractMessage(body: unknown): string | undefined {
  if (body == null) return undefined;
  if (typeof body === "string") return body.trim() || undefined;
  if (typeof body === "object") {
    const record = body as Record<string, unknown>;
    for (const key of ["message", "error", "error_description", "detail", "reason"]) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    // Grain sometimes returns { errors: [...] } or { errors: { field: [...] } }.
    if (record.errors != null) {
      try {
        return JSON.stringify(record.errors);
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** Strip query strings from URLs so tokens embedded there never reach logs. */
export function redactUrl(url: string): string {
  const index = url.indexOf("?");
  return index === -1 ? url : `${url.slice(0, index)}?…`;
}
