/** UTM attribution recorded with a submission (`meta.utm`). Only captured keys are present. */
export interface SubmissionUtm {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_term?: string;
  utm_content?: string;
}

/** Reference to a file uploaded through `/f/:formId/presign`, as submitted and as stored. */
export interface TryFormFileReference {
  _type: "file";
  /** Storage key from the presign response. */
  key: string;
  /** File name shown in TryForm. */
  name: string;
  /** Size in bytes. */
  size: number;
  /** MIME type. */
  type: string;
}

/**
 * Lifecycle of an ephemeral form: `pending` until the link is answered, cancelled or expires;
 * the other three are terminal.
 */
export type EphemeralFormStatus = "pending" | "completed" | "expired" | "cancelled";

/** Language of an ephemeral form's hosted page chrome: `en` (LTR) or `ar` (Arabic, RTL). */
export type EphemeralFormLocale = "en" | "ar";

/**
 * A file uploaded to a completed ephemeral form, as listed in `files` of
 * `GET /v1/ephemeral-forms/{id}` and of the `ephemeral.completed` webhook.
 *
 * Unlike `TryFormFileReference` (regular form submissions), the original file name is in
 * `filename`; there is no `name` property.
 */
export interface EphemeralFile {
  /** Field Key the file was uploaded to. */
  field: string;
  /** Storage object key, under `ephemeral/<workspace>/<id>/`. */
  key: string;
  /** The `fileKey` to pass to `tf.ephemeralForms.downloadFile(id, fileKey)`. */
  file_key: string;
  /** Original file name as uploaded, without any storage prefix. */
  filename: string;
  /** MIME type declared at upload, when known. */
  content_type: string | null;
  /** Bytes, as declared at upload. */
  size: number | null;
  /**
   * Authenticated download path on the API origin (same API key), e.g.
   * `/v1/ephemeral-forms/eph_…/files/…`. Prefer `tf.ephemeralForms.downloadFile`.
   */
  download_path: string;
}

/** Request details recorded with a submission. */
export interface SubmissionMeta {
  origin?: string | null;
  referrer?: string | null;
  user_agent?: string | null;
  country?: string | null;
  subject?: string | null;
  reply_to?: string | null;
  /** Present only when UTM parameters were captured. */
  utm?: SubmissionUtm;
  [key: string]: unknown;
}

/** Payload version of webhook envelopes sent by TryForm. */
export type WebhookApiVersion = "2026-10-30" | (string & {});

interface WebhookEnvelope<TType extends string, TData> {
  /** Delivery id. Same as the `webhook-id` header and unchanged across retries. */
  id: string;
  type: TType;
  /** ISO 8601 time the event was created. */
  timestamp: string;
  api_version: WebhookApiVersion;
  data: TData;
}

/** A submitted answer: a scalar, a list of choices, a file reference, or several files. */
export type WebhookFieldValue =
  | string
  | number
  | boolean
  | null
  | string[]
  | TryFormFileReference
  | TryFormFileReference[]
  | unknown;

/** `data` of `submission.created` and `submission.spam`. */
export interface SubmissionWebhookData {
  submission_id: string;
  form: { id: string; name: string };
  /** Answers by Field Key, as submitted. Files appear as `TryFormFileReference` objects. */
  fields: Record<string, WebhookFieldValue>;
  /** Request details: origin, referrer, user agent, country, `subject`, `reply_to`, and `utm`. */
  meta: SubmissionMeta;
  spam: { score: number; reasons: unknown[] };
  is_test: boolean;
  /** ISO 8601. Sort by this: order isn't guaranteed across retries. */
  created_at: string;
  submission_url: string;
}

/**
 * Envelopes over 512 KB are sent with `data` replaced by this marker. Fetch the submission
 * through the REST API instead.
 */
export interface TruncatedWebhookData {
  _tryform_truncated: true;
  original_size_bytes: number;
}

/** `data` of `endpoint.test`. */
export interface EndpointTestWebhookData {
  test?: true;
  message: string;
  timestamp: string;
}

export type SubmissionCreatedEvent = WebhookEnvelope<
  "submission.created",
  SubmissionWebhookData | TruncatedWebhookData
>;
export type SubmissionSpamEvent = WebhookEnvelope<
  "submission.spam",
  SubmissionWebhookData | TruncatedWebhookData
>;
export type EndpointTestEvent = WebhookEnvelope<"endpoint.test", EndpointTestWebhookData>;

// ---------------------------------------------------------------------------
// Ephemeral forms (sent to the request's own `callback_url`, never to webhook endpoints)
// ---------------------------------------------------------------------------

/** Fields shared by the `data` of every `ephemeral.*` event. Timestamps are ISO-8601 UTC. */
interface EphemeralWebhookDataBase<TStatus extends EphemeralFormStatus> {
  ephemeral_form_id: string;
  status: TStatus;
  title: string;
  requester_name: string | null;
  /** The opaque `context` given on create, or `null`. */
  context: Record<string, unknown> | null;
  expires_at: string;
  submitted_at: string | null;
  expired_at: string | null;
  cancelled_at: string | null;
}

/** `data` of `ephemeral.completed`. */
export interface EphemeralCompletedWebhookData extends EphemeralWebhookDataBase<"completed"> {
  submitted_at: string;
  /** Typed answers by Field Key (numbers, booleans, string arrays). Unanswered optional fields are omitted. */
  fields: Record<string, unknown>;
  /** Uploaded files. Download them with `tf.ephemeralForms.downloadFile(ephemeral_form_id, file.file_key)`. */
  files: EphemeralFile[];
}

/** `data` of `ephemeral.expired`. */
export interface EphemeralExpiredWebhookData extends EphemeralWebhookDataBase<"expired"> {
  expired_at: string;
}

/** `data` of `ephemeral.cancelled`. */
export interface EphemeralCancelledWebhookData extends EphemeralWebhookDataBase<"cancelled"> {
  cancelled_at: string;
}

/**
 * Sent when the respondent submits. Very large envelopes (over 512 KB) carry the truncation
 * marker instead: check `isTruncatedWebhookData(event.data)` and fetch the request with
 * `tf.ephemeralForms.get` in that case.
 */
export type EphemeralCompletedEvent = WebhookEnvelope<
  "ephemeral.completed",
  EphemeralCompletedWebhookData | TruncatedWebhookData
>;
/** Sent once when the link expires unanswered. */
export type EphemeralExpiredEvent = WebhookEnvelope<"ephemeral.expired", EphemeralExpiredWebhookData>;
/** Sent when the request is cancelled with `POST /v1/ephemeral-forms/{id}/cancel`. */
export type EphemeralCancelledEvent = WebhookEnvelope<"ephemeral.cancelled", EphemeralCancelledWebhookData>;

/** Every `ephemeral.*` event, discriminated by `type`. */
export type EphemeralWebhookEvent = EphemeralCompletedEvent | EphemeralExpiredEvent | EphemeralCancelledEvent;

export type EphemeralWebhookEventType = EphemeralWebhookEvent["type"];

/** Every event TryForm sends, discriminated by `type`. */
export type TryFormWebhookEvent =
  | SubmissionCreatedEvent
  | SubmissionSpamEvent
  | EndpointTestEvent
  | EphemeralWebhookEvent;

export type TryFormWebhookEventType = TryFormWebhookEvent["type"];

/** Whether an event is one of the `ephemeral.*` callbacks. */
export function isEphemeralWebhookEvent(event: TryFormWebhookEvent): event is EphemeralWebhookEvent {
  return typeof event?.type === "string" && event.type.startsWith("ephemeral.");
}

/** Whether an event's `data` was replaced by the size marker. */
export function isTruncatedWebhookData(data: unknown): data is TruncatedWebhookData {
  return (
    typeof data === "object" &&
    data !== null &&
    (data as { _tryform_truncated?: unknown })._tryform_truncated === true
  );
}

/** Whether a submitted value is a TryForm file reference. */
export function isFileReference(value: unknown): value is TryFormFileReference {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { _type?: unknown })._type === "file" &&
    typeof (value as { key?: unknown }).key === "string"
  );
}
