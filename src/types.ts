/**
 * Request and response types for the TryForm REST API (`/v1/*`, see the v1 OpenAPI spec) and the
 * public form endpoints (`/f/:formId`, `/f/:formId/schema`, `/f/:formId/presign`).
 */
import type {
  ConditionMatchMode,
  FieldCondition,
  FormField,
  FormFieldType,
  FormFieldValidation,
  FormLayoutMode,
  FormSchemaInput,
  FormSchemaV2,
  FormStep,
} from "./schema-types";
import type {
  EphemeralFile,
  EphemeralFormLocale,
  EphemeralFormStatus,
  SubmissionMeta,
  SubmissionUtm,
  TryFormFileReference,
} from "./webhook-types";

// ---------------------------------------------------------------------------
// Shared
// ---------------------------------------------------------------------------

/** A cursor-paginated list. Pass `next_cursor` as `cursor` to fetch the next page. */
export interface ListResponse<T> {
  object: "list";
  data: T[];
  has_more: boolean;
  next_cursor: string | null;
}

export interface PaginationParams {
  /** Page size, 1–100. Default 25. */
  limit?: number;
  /** Opaque `next_cursor` from the previous page. */
  cursor?: string;
}

/** Per-call overrides. */
export interface RequestOptions {
  /** Abort the request with your own signal. */
  signal?: AbortSignal;
  /** Override the client's timeout for this call, in milliseconds. */
  timeoutMs?: number;
  /** Extra headers for this call. */
  headers?: Record<string, string>;
}

export type ApiKeyScope =
  | "forms:read"
  | "forms:write"
  | "submissions:read"
  | "submissions:write"
  | "webhooks:read"
  | "webhooks:write"
  | "ephemeral:read"
  | "ephemeral:write";

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

export interface Workspace {
  object: "workspace";
  id: string;
  name: string;
  slug: string;
  plan: {
    tier: string;
    name: string;
    monthly_submission_limit: number;
    api_rate_limit_per_minute: number;
    entitlements: Record<string, boolean>;
  };
  api_key: {
    id: string;
    name: string;
    prefix: string;
    scopes: ApiKeyScope[];
    legacy_scopes: boolean;
  };
}

// ---------------------------------------------------------------------------
// Forms
// ---------------------------------------------------------------------------

export type FormStatus = "active" | "paused" | "disabled" | "test";
export type SpamCheckMode = "off" | "basic" | "shield" | "ikiform" | "turnstile";

export interface FormHostedUrls {
  /** Best URL to share for the workspace's current plan. */
  primary: string;
  standard: string;
  workspace: string | null;
  custom_domain: string | null;
  headless_endpoint: string;
}

export interface Form {
  id: string;
  object: "form";
  name: string;
  slug: string | null;
  status: FormStatus | (string & {});
  redirect_url: string | null;
  honeypot_field: string | null;
  spam_check: SpamCheckMode | (string & {});
  allowed_domains: string[];
  rate_limit_preset: string | null;
  submit_label: string | null;
  success_message: string | null;
  /** Whether the hosted page is published. When false the form is headless-only. */
  public_enabled: boolean;
  /** `POST` endpoint for headless submissions (always available). */
  headless_endpoint?: string;
  /** Normalised form schema (v2). Included on single-form responses. */
  fields_schema?: FormSchemaV2 | null;
  /** Shareable hosted page URLs, or null when the page isn't reachable. */
  hosted_urls?: FormHostedUrls | null;
  /** Unix epoch milliseconds. */
  created_at: number;
  /** Unix epoch milliseconds. */
  updated_at: number;
}

export interface ListFormsParams extends PaginationParams {
  status?: FormStatus;
}

export interface CreateFormInput {
  name: string;
  slug?: string;
  redirect_url?: string | null;
  spam_check?: SpamCheckMode;
  fields_schema?: FormSchemaInput | FormSchemaV2;
  /** Publish the hosted page. Defaults to true when the schema has at least one field. */
  public_enabled?: boolean;
}

export interface UpdateFormInput {
  name?: string;
  slug?: string;
  status?: FormStatus;
  redirect_url?: string | null;
  honeypot_field?: string | null;
  spam_check?: SpamCheckMode;
  allowed_domains?: string[] | null;
  fields_schema?: FormSchemaInput | FormSchemaV2;
  public_enabled?: boolean;
}

export interface FormDeleted {
  id: string;
  object: "form";
  deleted: true;
}

export interface FormStats {
  object: "form_stats";
  form_id: string;
  total_submissions: number;
  spam_submissions: number;
  last_7_days: number;
  last_30_days: number;
  latest_submission_at: number | null;
  generated_at: number;
}

// ---------------------------------------------------------------------------
// Public form schema (GET /f/:formId/schema)
// ---------------------------------------------------------------------------

/** Public metadata and schema of an active form, from `GET {formUrl}/f/:formId/schema`. */
export interface PublicFormSchema {
  id: string;
  title: string;
  description: string | null;
  /** Every submittable field across steps, in order, without `heading` blocks. */
  fields: FormField[];
  layout: FormLayoutMode;
  /** Steps in order, headings included. Step rules never appear on the first step. */
  steps: FormStep[];
  settings: {
    submit_label: string;
    success_message: string;
    strictValidation: boolean;
    captureUtm: boolean;
  };
  honeypot_field: string;
  turnstile_required: boolean;
  turnstile_site_key: string | null;
  challenge: { provider: string; site_key: string | null } | null;
  allow_file_uploads: boolean;
  max_file_size_mb: number;
  allowed_file_types: string[];
  /** Signed render timestamp; pass it back as `renderTimestamp` when submitting. */
  ts: string;
}

// ---------------------------------------------------------------------------
// Submissions
// ---------------------------------------------------------------------------

// Shared with webhook payloads; defined next to them so `tryform/webhooks` stands alone.
export type { SubmissionMeta, SubmissionUtm, TryFormFileReference };

export type SubmissionStatus = "received" | "spam";

export interface Submission {
  id: string;
  object: "submission";
  form_id: string;
  /** Answers by Field Key. File fields hold `TryFormFileReference` objects. */
  data: Record<string, unknown>;
  status: SubmissionStatus | (string & {});
  spam_score: number;
  spam_reasons: unknown[];
  meta: SubmissionMeta;
  /** Unix epoch milliseconds. */
  created_at: number;
}

export interface ListSubmissionsParams extends PaginationParams {
  status?: SubmissionStatus;
  /** Unix epoch milliseconds (inclusive). */
  created_after?: number;
  /** Unix epoch milliseconds (exclusive). */
  created_before?: number;
}

export interface SubmissionDeleted {
  id: string;
  object: "submission";
  deleted: true;
}

/** Answers for `POST /f/:formId`, keyed by Field Key. */
export type SubmissionFields = Record<string, unknown>;

export interface SubmitOptions extends RequestOptions {
  /**
   * UTM attribution, sent as `utm_*` query parameters on the form endpoint. Stored in the
   * submission's `meta.utm` when the form's `captureUtm` setting is on (the default).
   */
  utm?: SubmissionUtm;
  /** Cloudflare Turnstile token (`cf-turnstile-response`), for forms using Turnstile. */
  turnstileToken?: string;
  /** Stored as `meta.subject` and used as the notification email subject. */
  subject?: string;
  /** Stored as `meta.reply_to` and used as the notification email reply-to. */
  replyTo?: string;
  /** Signed render timestamp (`ts` from `forms.getSchema`), used by Shield spam checks. */
  renderTimestamp?: string;
  /** Mark the submission as a test (`?test=true`). */
  isTest?: boolean;
}

/** `201` response of `POST /f/:formId` for JSON clients. */
export interface SubmitResult {
  ok: true;
  /** The new submission's id. */
  id: string;
  is_test: boolean;
}

// ---------------------------------------------------------------------------
// Uploads
// ---------------------------------------------------------------------------

export interface PresignInput {
  /** Original file name. */
  filename: string;
  /** MIME type. Defaults to `application/octet-stream` on the server. */
  type?: string;
  /** Exact size in bytes, greater than 0. */
  size: number;
}

/** `200` response of `POST /f/:formId/presign`. */
export interface PresignResult {
  ok: true;
  /** Presigned `PUT` URL, valid for `expires_in` seconds. */
  upload_url: string;
  key: string;
  filename: string;
  size: number;
  /** Seconds until `upload_url` expires (900). */
  expires_in: number;
}

/** Anything `uploads.uploadFile` can send. */
export type UploadBody = Blob | ArrayBuffer | ArrayBufferView;

export interface UploadFileOptions extends RequestOptions {
  /** File name. Required unless the body is a `File` with a name. */
  filename?: string;
  /** MIME type. Defaults to the Blob's type, then `application/octet-stream`. */
  type?: string;
}

// ---------------------------------------------------------------------------
// Webhook endpoints
// ---------------------------------------------------------------------------

/** Events an endpoint can subscribe to. TryForm sends `submission.created` and `submission.spam`. */
export type WebhookEventSubscription =
  | "submission.created"
  | "submission.updated"
  | "submission.deleted"
  | "submission.spam";

export interface Webhook {
  id: string;
  object: "webhook_endpoint";
  form_id: string;
  url: string;
  event_types: string[];
  status: "active" | "disabled" | (string & {});
  /** Unix epoch milliseconds. */
  created_at: number;
}

export interface WebhookWithSecret extends Webhook {
  /** Signing secret (`whsec_…`). Returned only once, on creation. */
  secret: string;
}

export interface ListWebhooksParams extends PaginationParams {
  /** Only endpoints attached to this form. */
  form_id?: string;
}

export interface CreateWebhookInput {
  form_id: string;
  /** HTTPS URL on a public hostname. */
  url: string;
  /** Default `["submission.created"]`. */
  event_types?: WebhookEventSubscription[];
}

export interface UpdateWebhookInput {
  url?: string;
  event_types?: WebhookEventSubscription[];
  status?: "active" | "disabled";
}

export interface WebhookDeleted {
  id: string;
  object: "webhook_endpoint";
  deleted: true;
}

export type WebhookDeliveryStatus = "pending" | "succeeded" | "failed" | "cancelled";

export interface WebhookDelivery {
  /** Delivery id, also sent as the `webhook-id` header. */
  id: string;
  object: "webhook_delivery";
  webhook_id: string;
  form_id: string | null;
  submission_id: string | null;
  event_type: string;
  status: WebhookDeliveryStatus;
  attempt_count: number;
  /** @deprecated Alias of `http_status`. */
  last_status_code: number | null;
  /** HTTP status of the latest attempt; null on timeout or network error. */
  http_status: number | null;
  last_error: string | null;
  duration_ms: number | null;
  next_attempt_at: number | null;
  created_at: number;
  request_url: string | null;
  /** Lower-cased header names. Sensitive values are `[REDACTED]`. */
  request_headers: Record<string, string>;
  /** The JSON envelope exactly as sent. */
  request_body: string;
  response_headers: Record<string, string> | null;
  /** Response body, capped at 16 KB. */
  response_body: string | null;
  response_truncated: boolean;
  /** For a replay, the id of the delivery it re-sent. */
  replayed_from_id: string | null;
}

export interface ListWebhookDeliveriesParams extends PaginationParams {
  status?: WebhookDeliveryStatus;
}

// ---------------------------------------------------------------------------
// Ephemeral forms
// ---------------------------------------------------------------------------

// Shared with webhook payloads; defined next to them so `tryform/webhooks` stands alone.
export type { EphemeralFile, EphemeralFormLocale, EphemeralFormStatus };

/**
 * A shorthand field for `ephemeralForms.create({ fields })` or a shorthand step. `name` is the
 * Field Key answers come back under. The server validates it (strict validation is always on)
 * and answers `422 invalid_schema` with typed issues when it is wrong.
 */
export interface EphemeralShorthandField {
  /** Field Key: `[a-z0-9_]`, unique across the form. */
  name: string;
  type: FormFieldType;
  label?: string;
  required?: boolean;
  /** Choices for `radio`, `checkboxes` and `select`. `value|Label` sets a separate submitted value. */
  options?: string[];
  placeholder?: string;
  description?: string;
  validation?: FormFieldValidation;
  /** Show the field only when these rules match. */
  conditions?: FieldCondition[];
  conditionMatch?: ConditionMatchMode;
  [key: string]: unknown;
}

/** A shorthand step for `ephemeralForms.create({ steps })`. */
export interface EphemeralShorthandStep {
  id?: string;
  title: string;
  description?: string;
  fields: EphemeralShorthandField[];
  /** Show the step only when these rules match. Never allowed on the first step. */
  conditions?: FieldCondition[];
  conditionMatch?: ConditionMatchMode;
  [key: string]: unknown;
}

/** Exactly one of `fields`, `steps` or `schema` describes the form. */
export type EphemeralFormSchemaSource =
  | {
      /** Shorthand single-step schema. */
      fields: EphemeralShorthandField[];
      steps?: never;
      schema?: never;
    }
  | {
      /** Shorthand multi-step schema. */
      steps: EphemeralShorthandStep[];
      fields?: never;
      schema?: never;
    }
  | {
      /** A full form schema v2 (`{ version: 2, steps: [...] }`), e.g. from `zodToTryFormSchema`. */
      schema: FormSchemaV2 | FormSchemaInput;
      fields?: never;
      steps?: never;
    };

/** At most one of `expires_in_seconds` and `expires_at`. Omit both for the default (24 h). */
export type EphemeralFormExpiry =
  | {
      /** Link lifetime in seconds: 60 minimum, at most 7 days on Free and 30 days on paid plans. */
      expires_in_seconds?: number;
      expires_at?: never;
    }
  | {
      /** Absolute expiry (ISO-8601), held to the same bounds as `expires_in_seconds`. */
      expires_at?: string;
      expires_in_seconds?: never;
    };

interface EphemeralFormCreateBase {
  /** Page heading, 1–200 characters. */
  title: string;
  /** Up to 2 000 characters. */
  description?: string;
  /** Who is asking, e.g. your agent or workflow name ("Requested by …"), up to 80 characters. */
  requester_name?: string;
  /**
   * Language of the hosted page chrome (Submit, Continue, Back, "Step X of Y", status pages).
   * Your own title, labels and options are shown as sent. Omit to detect direction from the text.
   */
  locale?: EphemeralFormLocale;
  /** Initial answers by Field Key; `hidden` fields always submit these values (max 32 KB). */
  prefill?: Record<string, unknown>;
  /** Opaque JSON returned with the result and in webhooks, never shown to the respondent (max 16 KB). */
  context?: Record<string, unknown>;
  /** Days uploaded files are kept after completion: 1–7 on Free, 1–30 on paid plans (default 7). */
  file_retention_days?: number;
  /** Public HTTPS URL that receives the signed `ephemeral.*` webhook. */
  callback_url?: string;
  /**
   * Signing secret for `callback_url` (16–256 characters). Omit it to have a `whsec_…` secret
   * generated and returned once as `callback_secret`.
   */
  callback_secret?: string;
}

/** Body of `POST /v1/ephemeral-forms`. */
export type CreateEphemeralFormInput = EphemeralFormCreateBase & EphemeralFormSchemaSource & EphemeralFormExpiry;

/** Options for `ephemeralForms.create`. */
export interface CreateEphemeralFormOptions extends RequestOptions {
  /**
   * Sent as the `Idempotency-Key` header (up to 128 printable ASCII characters). Retrying a
   * create with the same key returns the original request (HTTP 200) instead of creating
   * another: with its `url` while `pending`, with `url: null` once terminal.
   */
  idempotencyKey?: string;
}

/** An ephemeral form, from `GET /v1/ephemeral-forms/{id}`, `list` and `cancel`. */
export interface EphemeralForm {
  id: string;
  object: "ephemeral_form";
  status: EphemeralFormStatus;
  /**
   * The one-time link (`https://form.tryform.io/t/eft_…`). Only returned by `create` (and an
   * idempotent replay while `pending`); `null` everywhere else.
   */
  url: string | null;
  title: string;
  description: string | null;
  requester_name: string | null;
  locale: EphemeralFormLocale | null;
  context: Record<string, unknown> | null;
  prefill: Record<string, unknown>;
  callback_url: string | null;
  /** ISO-8601 UTC. */
  expires_at: string;
  submitted_at: string | null;
  cancelled_at: string | null;
  expired_at: string | null;
  /** When uploaded files are deleted; `null` when there are none left to delete. */
  file_retention_at: string | null;
  /** The `ephemeral.*` callback delivery, once dispatched. */
  webhook_delivery_id: string | null;
  /**
   * `completed` only: answers by Field Key as typed JSON (numbers, booleans, string arrays).
   * Unanswered optional fields are omitted.
   */
  response: Record<string, unknown> | null;
  files: EphemeralFile[];
  created_at: string;
  updated_at: string;
}

/** Response of `ephemeralForms.create`. */
export interface EphemeralFormCreated extends EphemeralForm {
  /**
   * Generated `whsec_…` signing secret for `callback_url`. Returned once, on the create that
   * generated it.
   */
  callback_secret?: string;
  /** Prefill keys that were dropped (unknown Field Keys, `file` fields, reserved keys). */
  ignored_prefill_keys?: string[];
  /**
   * Set by the SDK, not part of the JSON body: `true` when the API answered an idempotent
   * replay (HTTP 200 / `Idempotent-Replayed: true`) instead of creating a new request (201).
   */
  replayed: boolean;
}

export interface ListEphemeralFormsParams {
  /** Only requests in this (effective) status. A pending request past `expires_at` is `expired`. */
  status?: EphemeralFormStatus;
  /** Page size, 1–100. Default 20. */
  limit?: number;
  /** Opaque `next_cursor` from the previous page. */
  cursor?: string;
}
