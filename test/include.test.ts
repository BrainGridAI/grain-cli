import { describe, expect, it } from "vitest";

import { flattenList, parseRecordingInclude } from "../src/util/include.js";
import { slugify, mediaExtension } from "../src/util/fs.js";

describe("parseRecordingInclude", () => {
  it("returns undefined for no tokens", () => {
    expect(parseRecordingInclude(undefined)).toBeUndefined();
    expect(parseRecordingInclude([])).toBeUndefined();
  });

  it("maps aliases to canonical keys", () => {
    expect(parseRecordingInclude(["summary", "people", "actions"])).toEqual({
      ai_summary: true,
      participants: true,
      ai_action_items: true,
    });
  });

  it("expands all", () => {
    const inc = parseRecordingInclude(["all"]);
    expect(inc?.participants).toBe(true);
    expect(inc?.ai_summary).toBe(true);
    expect(inc?.ai_template_sections).toBe(true);
  });

  it("splits comma-separated values", () => {
    expect(flattenList(["a,b", "c"])).toEqual(["a", "b", "c"]);
  });

  it("throws on unknown include", () => {
    expect(() => parseRecordingInclude(["bogus"])).toThrow(/Unknown include/);
  });
});

describe("fs helpers", () => {
  it("slugifies titles", () => {
    expect(slugify("All Hands / Q1 Review!")).toBe("all-hands-q1-review");
    expect(slugify("")).toBe("recording");
  });

  it("maps media types to extensions", () => {
    expect(mediaExtension("video", "video/mp4")).toBe("mp4");
    expect(mediaExtension("audio", null)).toBe("mp3");
    expect(mediaExtension(undefined, "video/quicktime")).toBe("mov");
  });
});
