/**
 * Type definitions for the Grain Public API v2.
 *
 * Mirrors https://developers.grain.com/ (version 2025-10-31). These types describe
 * request/response payloads exactly as documented so the client and commands can be
 * fully type-checked against the real API contract.
 */

export const DEFAULT_BASE_URL = "https://api.grain.com";
export const AUTHORIZE_URL = "https://grain.com/_/public-api/oauth2/authorize";
export const CURRENT_API_VERSION = "2025-10-31";

/** All API versions the CLI knows about (newest first). */
export const KNOWN_API_VERSIONS = ["2025-10-31"] as const;

// ---------------------------------------------------------------------------
// Enumerations
// ---------------------------------------------------------------------------

export type MediaType = "audio" | "transcript" | "video";

export type RecordingSource =
  | "aircall"
  | "local_capture"
  | "meet"
  | "teams"
  | "upload"
  | "webex"
  | "zoom"
  | "other";

/** Scope of a meeting participant. */
export type ParticipantScope = "internal" | "external" | "unknown";

/** Scope of a meeting type / participant filter. */
export type Scope = "internal" | "external";

/** Recording attendance filter (Personal API only). */
export type Attendance = "hosted" | "attended";

export type HookType =
  | "recording_added"
  | "recording_updated"
  | "recording_deleted"
  | "highlight_added"
  | "highlight_updated"
  | "highlight_deleted"
  | "story_added"
  | "story_updated"
  | "story_deleted"
  | "upload_status";

export const HOOK_TYPES: readonly HookType[] = [
  "recording_added",
  "recording_updated",
  "recording_deleted",
  "highlight_added",
  "highlight_updated",
  "highlight_deleted",
  "story_added",
  "story_updated",
  "story_deleted",
  "upload_status",
];

export type HookState = "enabled" | "disabled";

export type AiActionItemStatus = "pending" | "completed";

export type TranscriptTextFormat = "txt" | "vtt" | "srt";

export type AiTemplateFormat = "json" | "markdown" | "text";

// ---------------------------------------------------------------------------
// Core resources
// ---------------------------------------------------------------------------

export interface Team {
  id: string;
  name: string;
}

export interface User {
  id: string;
  name: string;
  email: string;
}

export interface MeetingType {
  id: string;
  name: string;
  scope: Scope;
}

export interface Participant {
  id: string;
  name: string;
  email: string | null;
  scope: ParticipantScope;
  confirmed_attendee: boolean;
  /** Present only when `include.hubspot` was requested. */
  hs_contact_id?: string | null;
}

export interface RecordingMeetingType {
  id: string;
  name: string;
  scope: Scope;
}

export interface CalendarEvent {
  ical_uid: string | null;
  scheduled_start_datetime: string | null;
  scheduled_end_datetime: string | null;
}

export interface AiActionItemAssignee {
  id: string;
  name: string;
  user_id: string | null;
}

export interface AiActionItem {
  status: AiActionItemStatus;
  timestamp: number;
  text: string;
  assignee: AiActionItemAssignee | null;
}

export interface AiSummary {
  /** Markdown-formatted summary text. */
  text: string;
}

export interface HubspotData {
  hubspot_company_ids: string[];
  hubspot_deal_ids: string[];
}

export interface PrivateNotes {
  /** Markdown-formatted private notes text. */
  text: string;
}

export interface AiTemplateSection {
  title: string;
  /** Fields depend on the section type. */
  data: unknown;
}

export interface Highlight {
  id: string;
  recording_id: string;
  /** Small description of the clip, equivalent to a title. */
  text: string;
  /** Transcript of the clip formatted as text. */
  transcript: string;
  speakers: string[];
  /** Timestamp in ms from the recording of when the clip starts. */
  timestamp: number;
  /** Duration of the clip in ms. */
  duration: number;
  tags: string[];
  url: string;
  thumbnail_url: string;
  created_datetime: string;
}

export interface Recording {
  id: string;
  title: string;
  start_datetime: string;
  end_datetime: string;
  duration_ms: number;
  media_type: MediaType;
  source: RecordingSource;
  url: string;
  thumbnail_url: string | null;
  tags: string[];
  teams: Team[];
  meeting_type: RecordingMeetingType | null;

  // Include-gated fields (present only when requested via `include`).
  highlights?: Highlight[];
  participants?: Participant[];
  ai_action_items?: AiActionItem[];
  ai_summary?: AiSummary;
  ai_template_sections?: AiTemplateSection[];
  private_notes?: PrivateNotes | null;
  calendar_event?: CalendarEvent | null;
  hubspot?: HubspotData;
}

export interface TranscriptSegment {
  participant_id: string | null;
  speaker: string;
  /** Timestamp in ms from the recording of when this section started. */
  start: number;
  /** Timestamp in ms from the recording of when this section ended. */
  end: number;
  text: string;
}

export interface Hook {
  id: string;
  enabled: boolean;
  hook_url: string;
  hook_type: HookType;
  include: Record<string, unknown>;
  inserted_at: string;
}

// ---------------------------------------------------------------------------
// Request bodies / query objects
// ---------------------------------------------------------------------------

export interface RecordingFilter {
  /** ISO8601. Only recordings whose start_datetime is after this date (exclusive). */
  before_datetime?: string;
  /** ISO8601. Only recordings whose start_datetime is before this date (inclusive). */
  after_datetime?: string;
  /** Personal API only. */
  attendance?: Attendance;
  participant_scope?: Scope;
  title_search?: string;
  /** Team UUID (from List Teams). */
  team?: string;
  /** Meeting type UUID (from List Meeting Types). */
  meeting_type?: string;
}

export interface AiTemplateSectionsInclude {
  /** Defaults to "json". */
  format?: AiTemplateFormat;
  /** Case-insensitive title match. */
  allowed_sections?: string[];
}

export interface RecordingInclude {
  highlights?: boolean;
  participants?: boolean;
  ai_action_items?: boolean;
  ai_summary?: boolean;
  /** Personal API only. */
  private_notes?: boolean;
  calendar_event?: boolean;
  hubspot?: boolean;
  ai_template_sections?: AiTemplateSectionsInclude | boolean;
}

export interface HighlightInclude {
  transcript?: boolean;
  speakers?: boolean;
}

export interface HookFilter {
  hook_type?: HookType;
  state?: HookState;
}

export interface ListRecordingsRequest {
  cursor?: string;
  filter?: RecordingFilter;
  include?: RecordingInclude;
}

export interface ListRecordingsResponse {
  cursor: string | null;
  recordings: Recording[];
}

export interface GetRecordingRequest {
  include?: RecordingInclude;
}

export interface UpdateRecordingRequest {
  title: string;
}

export interface UploadUrlRequest {
  filename: string;
  /** Required for Workspace API tokens; the user that will own the recording. */
  user_id?: string;
}

export interface UploadUrlResponse {
  uuid: string;
  url: string;
  max_duration_sec: number;
  max_upload_bytes: number;
}

export interface CreateHookRequest {
  hook_url: string;
  hook_type: HookType;
  include?: RecordingInclude | HighlightInclude | Record<string, unknown>;
}

export interface ListHooksResponse {
  hooks: Hook[];
}

export interface ListUsersResponse {
  users: User[];
}

export interface ListTeamsResponse {
  teams: Team[];
}

export interface ListMeetingTypesResponse {
  meeting_types: MeetingType[];
}

export interface SuccessResponse {
  success: true;
}

// ---------------------------------------------------------------------------
// OAuth2
// ---------------------------------------------------------------------------

export type OAuthGrantType = "authorization_code" | "refresh_token";

export interface OAuthTokenResponse {
  token_type: string;
  access_token: string;
  /** Absent for some legacy clients (token never expires). */
  refresh_token?: string;
  /** Seconds until expiry. Absent for some legacy clients. */
  expires_in?: number;
}

// ---------------------------------------------------------------------------
// Webhook payloads (delivered to hook_url)
// ---------------------------------------------------------------------------

export interface HookPayload {
  type: HookType;
  user_id: string;
  data: Recording | Highlight | Record<string, unknown>;
}
