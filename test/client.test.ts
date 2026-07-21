import { describe, expect, it } from "vitest";

import { GrainClient, type FetchLike } from "../src/api/client.js";
import { GrainApiError, GrainNetworkError } from "../src/api/errors.js";

interface Recorded {
  url: string;
  init: RequestInit;
}

function mockFetch(responses: Array<Response | (() => Response)>): {
  fetch: FetchLike;
  calls: Recorded[];
} {
  const calls: Recorded[] = [];
  let i = 0;
  const fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? {} });
    const next = responses[Math.min(i, responses.length - 1)];
    i += 1;
    return typeof next === "function" ? next() : next;
  }) as unknown as FetchLike;
  return { fetch, calls };
}

function json(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function makeClient(fetch: FetchLike, overrides = {}): GrainClient {
  return new GrainClient({
    token: "tok_123",
    fetch,
    sleep: async () => {},
    maxRetries: 3,
    ...overrides,
  });
}

describe("GrainClient request shaping", () => {
  it("sends auth + version headers and a JSON body for listRecordings", async () => {
    const { fetch, calls } = mockFetch([json({ cursor: null, recordings: [] })]);
    const client = makeClient(fetch, { apiVersion: "2025-10-31" });

    await client.listRecordings({ filter: { title_search: "hands" } });

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url).toBe("https://api.grain.com/_/public-api/v2/recordings");
    expect(call.init.method).toBe("POST");
    const headers = call.init.headers as Record<string, string>;
    expect(headers["authorization"]).toBe("Bearer tok_123");
    expect(headers["public-api-version"]).toBe("2025-10-31");
    expect(headers["content-type"]).toBe("application/json");
    expect(JSON.parse(String(call.init.body))).toEqual({ filter: { title_search: "hands" } });
  });

  it("encodes ids and tags into the path", async () => {
    const { fetch, calls } = mockFetch([json({ success: true }), json({ success: true })]);
    const client = makeClient(fetch);

    await client.addTag("rec-1", "product/launch");
    await client.removeTag("rec 2", "tág");

    expect(calls[0]!.url).toBe("https://api.grain.com/_/public-api/v2/recordings/rec-1/tags");
    expect(calls[1]!.url).toBe(
      "https://api.grain.com/_/public-api/v2/recordings/rec%202/tags/t%C3%A1g",
    );
  });

  it("shares to a team via body, not the path", async () => {
    const { fetch, calls } = mockFetch([json({ success: true })]);
    const client = makeClient(fetch);
    await client.shareToTeam("rec-1", "team-9");
    expect(calls[0]!.url).toBe("https://api.grain.com/_/public-api/v2/recordings/rec-1/teams");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ team_id: "team-9" });
  });

  it("does not send auth/version headers for oauth token", async () => {
    const { fetch, calls } = mockFetch([json({ token_type: "bearer", access_token: "a" })]);
    const client = makeClient(fetch);
    await client.oauthToken({ grant_type: "refresh_token", refresh_token: "r", client_id: "c" });
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers["authorization"]).toBeUndefined();
    expect(headers["public-api-version"]).toBeUndefined();
  });

  it("returns transcript text for text formats", async () => {
    const { fetch, calls } = mockFetch([
      new Response("Obi Wan: Hello", { status: 200, headers: { "content-type": "text/plain" } }),
    ]);
    const client = makeClient(fetch);
    const text = await client.getTranscriptText("rec-1", "srt");
    expect(text).toBe("Obi Wan: Hello");
    expect(calls[0]!.url).toBe(
      "https://api.grain.com/_/public-api/v2/recordings/rec-1/transcript.srt",
    );
    expect(calls[0]!.init.method).toBe("GET");
    // Text/media endpoints must not send an application/json Accept (would 406).
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers["accept"]).toBe("*/*");
  });
});

describe("GrainClient pagination", () => {
  it("follows cursors across pages", async () => {
    const { fetch } = mockFetch([
      json({ cursor: "c2", recordings: [{ id: "a" }, { id: "b" }] }),
      json({ cursor: null, recordings: [{ id: "c" }] }),
    ]);
    const client = makeClient(fetch);
    const all = await client.collectRecordings();
    expect(all.map((r) => r.id)).toEqual(["a", "b", "c"]);
  });

  it("respects a limit and stops early", async () => {
    const { fetch, calls } = mockFetch([
      json({ cursor: "c2", recordings: [{ id: "a" }, { id: "b" }] }),
      json({ cursor: null, recordings: [{ id: "c" }] }),
    ]);
    const client = makeClient(fetch);
    const some = await client.collectRecordings({}, 2);
    expect(some.map((r) => r.id)).toEqual(["a", "b"]);
    expect(calls).toHaveLength(1); // stopped before fetching page 2
  });
});

describe("GrainClient retry + errors", () => {
  it("retries on 429 then succeeds", async () => {
    const { fetch, calls } = mockFetch([
      new Response("rate limited", {
        status: 429,
        headers: { "retry-after": "0", "x-ratelimit-limit": "300", "x-ratelimit-remaining": "0" },
      }),
      json({ cursor: null, recordings: [] }, { headers: { "content-type": "application/json", "x-ratelimit-limit": "300", "x-ratelimit-remaining": "299" } }),
    ]);
    const client = makeClient(fetch);
    const res = await client.listRecordings();
    expect(res.recordings).toEqual([]);
    expect(calls).toHaveLength(2);
    // lastRateLimit reflects the most recent (successful) response.
    expect(client.lastRateLimit?.limit).toBe(300);
    expect(client.lastRateLimit?.remaining).toBe(299);
  });

  it("maps a 404 to a GrainApiError with parsed message", async () => {
    const { fetch } = mockFetch([
      new Response(JSON.stringify({ message: "not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      }),
    ]);
    const client = makeClient(fetch, { maxRetries: 0 });
    await expect(client.getRecording("missing")).rejects.toMatchObject({
      status: 404,
      isNotFound: true,
    });
    await expect(client.getRecording("missing")).rejects.toBeInstanceOf(GrainApiError);
  });

  it("gives up after maxRetries on repeated 500s", async () => {
    const { fetch, calls } = mockFetch([
      () => new Response("boom", { status: 500 }),
    ]);
    const client = makeClient(fetch, { maxRetries: 2 });
    await expect(client.listUsers()).rejects.toMatchObject({ status: 500 });
    expect(calls).toHaveLength(3); // initial + 2 retries
  });

  it("retries once on a network error, then succeeds", async () => {
    let calls = 0;
    const fetch = (async () => {
      calls += 1;
      if (calls === 1) throw new Error("ECONNRESET");
      return json({ users: [] });
    }) as unknown as FetchLike;
    const client = makeClient(fetch, { maxRetries: 2 });
    await expect(client.listUsers()).resolves.toEqual([]);
    expect(calls).toBe(2);
  });

  it("throws GrainNetworkError after exhausting retries on persistent network errors", async () => {
    let calls = 0;
    const fetch = (async () => {
      calls += 1;
      throw new Error("boom");
    }) as unknown as FetchLike;
    const client = makeClient(fetch, { maxRetries: 2 });
    await expect(client.listUsers()).rejects.toBeInstanceOf(GrainNetworkError);
    expect(calls).toBe(3);
  });

  it("does not retry when the caller's signal is already aborted", async () => {
    const controller = new AbortController();
    controller.abort();
    let calls = 0;
    const fetch = (async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      if (init?.signal?.aborted) {
        const err = new Error("aborted");
        err.name = "AbortError";
        throw err;
      }
      return json({});
    }) as unknown as FetchLike;
    const client = makeClient(fetch, { maxRetries: 3 });
    await expect(client.downloadRecording("r1", controller.signal)).rejects.toBeInstanceOf(
      GrainNetworkError,
    );
    expect(calls).toBe(1);
  });
});
