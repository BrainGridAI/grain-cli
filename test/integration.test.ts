import { createServer, type Server } from "node:http";
import { readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { Readable } from "node:stream";
import type { AddressInfo } from "node:net";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { GrainClient } from "../src/api/client.js";
import { streamResponseToFile } from "../src/util/download.js";

interface ReceivedRequest {
  method: string;
  path: string;
  auth: string | undefined;
  version: string | undefined;
  body: string;
}

const received: ReceivedRequest[] = [];
let server: Server;
let baseUrl: string;

function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  return new Promise((resolve) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c as Buffer));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
  });
}

beforeAll(async () => {
  server = createServer(async (req, res) => {
    const body = await readBody(req);
    const url = new URL(req.url ?? "/", "http://localhost");
    received.push({
      method: req.method ?? "",
      path: url.pathname,
      auth: req.headers["authorization"],
      version: req.headers["public-api-version"] as string | undefined,
      body,
    });
    const send = (status: number, payload: unknown, contentType = "application/json") => {
      res.writeHead(status, {
        "content-type": contentType,
        "x-ratelimit-limit": "300",
        "x-ratelimit-remaining": "295",
      });
      res.end(typeof payload === "string" ? payload : JSON.stringify(payload));
    };

    const p = url.pathname;
    if (req.method === "POST" && p === "/_/public-api/v2/recordings") {
      send(200, { cursor: null, recordings: [{ id: "r1", title: "All Hands" }] });
    } else if (req.method === "POST" && p === "/_/public-api/v2/recordings/r1") {
      send(200, { id: "r1", title: "All Hands", participants: [{ id: "u1", name: "Luke" }] });
    } else if (req.method === "GET" && p === "/_/public-api/v2/recordings/r1/transcript") {
      send(200, [{ start: 0, end: 1000, text: "Hi", speaker: "Luke", participant_id: "u1" }]);
    } else if (req.method === "GET" && p === "/_/public-api/v2/recordings/r1/transcript.txt") {
      send(200, "Luke: Hi", "text/plain");
    } else if (req.method === "GET" && p === "/_/public-api/v2/recordings/r1/download") {
      res.writeHead(200, { "content-type": "video/mp4", "content-length": "5" });
      res.end(Buffer.from("hello"));
    } else if (req.method === "POST" && p === "/_/public-api/v2/users") {
      send(200, { users: [{ id: "u1", name: "Luke", email: "luke@example.com" }] });
    } else if (req.method === "PUT" && p === "/upload-target") {
      send(200, { ok: true });
    } else {
      send(404, { message: "not found" });
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  baseUrl = `http://127.0.0.1:${port}`;
});

afterAll(() => {
  server.close();
});

function client(): GrainClient {
  return new GrainClient({ token: "tok", baseUrl, apiVersion: "2025-10-31", maxRetries: 0 });
}

describe("integration against a live HTTP server", () => {
  it("lists recordings with the right headers", async () => {
    const res = await client().listRecordings({ filter: { title_search: "hands" } });
    expect(res.recordings[0]!.title).toBe("All Hands");
    const last = received.at(-1)!;
    expect(last.auth).toBe("Bearer tok");
    expect(last.version).toBe("2025-10-31");
    expect(JSON.parse(last.body)).toEqual({ filter: { title_search: "hands" } });
  });

  it("gets a recording and parses includes", async () => {
    const rec = await client().getRecording("r1", { participants: true });
    expect(rec.participants?.[0]!.name).toBe("Luke");
  });

  it("fetches json and text transcripts", async () => {
    const segments = await client().getTranscript("r1");
    expect(segments[0]!.text).toBe("Hi");
    const text = await client().getTranscriptText("r1", "txt");
    expect(text).toBe("Luke: Hi");
  });

  it("streams a download to disk", async () => {
    const dir = mkdtempSync(join(tmpdir(), "grain-dl-"));
    try {
      const response = await client().downloadRecording("r1");
      const dest = join(dir, "video.mp4");
      const bytes = await streamResponseToFile(response, dest);
      expect(bytes).toBe(5);
      expect(readFileSync(dest, "utf8")).toBe("hello");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("lists users", async () => {
    const users = await client().listUsers();
    expect(users[0]!.email).toBe("luke@example.com");
  });

  it("PUTs a streamed body to a presigned upload URL", async () => {
    await client().uploadToUrl(`${baseUrl}/upload-target`, Readable.from(["chunk-data"]), {
      contentType: "video/mp4",
      contentLength: 10,
    });
    const last = received.at(-1)!;
    expect(last.method).toBe("PUT");
    expect(last.path).toBe("/upload-target");
    expect(last.body).toBe("chunk-data");
    // Presigned uploads must not carry the Grain bearer token.
    expect(last.auth).toBeUndefined();
  });
});
