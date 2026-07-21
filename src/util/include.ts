import { GrainConfigError } from "../api/errors.js";
import type { RecordingInclude } from "../api/types.js";

const CANONICAL: Record<string, keyof RecordingInclude> = {
  highlights: "highlights",
  clips: "highlights",
  participants: "participants",
  people: "participants",
  ai_action_items: "ai_action_items",
  action_items: "ai_action_items",
  actions: "ai_action_items",
  ai_summary: "ai_summary",
  summary: "ai_summary",
  private_notes: "private_notes",
  notes: "private_notes",
  calendar_event: "calendar_event",
  calendar: "calendar_event",
  hubspot: "hubspot",
  ai_template_sections: "ai_template_sections",
  template_sections: "ai_template_sections",
  templates: "ai_template_sections",
};

const ALL_KEYS: (keyof RecordingInclude)[] = [
  "highlights",
  "participants",
  "ai_action_items",
  "ai_summary",
  "private_notes",
  "calendar_event",
  "hubspot",
  "ai_template_sections",
];

/** Split comma-separated / repeated include flags into a flat list of tokens. */
export function flattenList(values: string[] | undefined): string[] {
  if (!values) return [];
  return values
    .flatMap((v) => v.split(","))
    .map((v) => v.trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Build a RecordingInclude from user-provided tokens. Accepts canonical keys and
 * friendly aliases (summary, notes, calendar, actions, …), plus "all".
 */
export function parseRecordingInclude(values: string[] | undefined): RecordingInclude | undefined {
  const tokens = flattenList(values);
  if (tokens.length === 0) return undefined;

  const include: RecordingInclude = {};
  for (const token of tokens) {
    if (token === "all") {
      for (const key of ALL_KEYS) include[key] = true;
      continue;
    }
    const canonical = CANONICAL[token];
    if (!canonical) {
      throw new GrainConfigError(
        `Unknown include "${token}". Valid values: ${ALL_KEYS.join(", ")} (or "all").`,
      );
    }
    include[canonical] = true;
  }
  return include;
}
