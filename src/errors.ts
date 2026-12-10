/**
 * Typed errors thrown by the TryForm SDK.
 *
 * Every class sets its own `name` and restores its prototype, so `instanceof` works after
 * transpilation to ES5-style classes and across the `tryform` / `tryform/errors` entrypoints.
 */

export interface TryFormErrorOptions {
  /** HTTP status of the failed response, or `0` when no response arrived. */
  status: number;
  /** Machine-readable error code, e.g. `insufficient_scope` or `validation_failed`. */
  code: string;
  message: string;
  /** The `X-Request-Id` response header, when TryForm sent one. Quote it to support. */
  requestId?: string;
  /** Extra detail from the error envelope (`error.details`, `required_scope`, …). */
  details?: unknown;
  cause?: unknown;
}

/** An HTTP or transport error returned by a TryForm endpoint. */
export class TryFormError extends Error {
  /** HTTP status, or `0` when the request never got a response (network error, missing key). */
  readonly status: number;
  /** Machine-readable error code. */
  readonly code: string;
  /** The `X-Request-Id` response header, when present. */
  readonly requestId?: string;
  /** Extra detail from the error envelope. */
  readonly details?: unknown;

  constructor(options: TryFormErrorOptions) {
    super(options.message, options.cause === undefined ? undefined : { cause: options.cause });
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "TryFormError";
    this.status = options.status;
    this.code = options.code;
    if (options.requestId !== undefined) this.requestId = options.requestId;
    if (options.details !== undefined) this.details = options.details;
  }
}

/**
 * HTTP `422 validation_failed` from `POST /f/:formId` on a form with `strictValidation` on.
 * `fieldErrors` maps each failing Field Key to its message.
 */
export class TryFormValidationError extends TryFormError {
  declare readonly status: 422;
  declare readonly code: "validation_failed";
  /** Field Key → message for each field that failed validation. */
  readonly fieldErrors: Record<string, string>;

  constructor(options: {
    message?: string;
    fieldErrors: Record<string, string>;
    requestId?: string;
    details?: unknown;
  }) {
    super({
      status: 422,
      code: "validation_failed",
      message: options.message ?? "Please fix the highlighted fields.",
      ...(options.requestId !== undefined ? { requestId: options.requestId } : {}),
      ...(options.details !== undefined ? { details: options.details } : {}),
    });
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "TryFormValidationError";
    this.fieldErrors = { ...options.fieldErrors };
  }
}

/** Why a webhook failed verification. */
export type TryFormWebhookSignatureErrorReason =
  | "missing_headers"
  | "invalid_timestamp"
  | "timestamp_out_of_tolerance"
  | "invalid_signature"
  | "invalid_json";

/** A webhook request that failed signature, timestamp or payload checks. Respond with `400`. */
export class TryFormWebhookSignatureError extends Error {
  readonly reason: TryFormWebhookSignatureErrorReason;

  constructor(reason: TryFormWebhookSignatureErrorReason, message?: string, options?: { cause?: unknown }) {
    super(message ?? defaultWebhookMessage(reason), options?.cause === undefined ? undefined : { cause: options.cause });
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "TryFormWebhookSignatureError";
    this.reason = reason;
  }
}

function defaultWebhookMessage(reason: TryFormWebhookSignatureErrorReason): string {
  switch (reason) {
    case "missing_headers":
      return "Missing webhook-id, webhook-timestamp or webhook-signature header";
    case "invalid_timestamp":
      return "The webhook-timestamp header is not a Unix time in seconds";
    case "timestamp_out_of_tolerance":
      return "The webhook-timestamp is outside the allowed tolerance";
    case "invalid_signature":
      return "No webhook-signature matched the payload";
    case "invalid_json":
      return "The webhook body is not valid JSON";
  }
}

/** A request that did not finish within its timeout. */
export class TryFormTimeoutError extends Error {
  /** The timeout that elapsed, in milliseconds. */
  readonly timeoutMs: number;

  constructor(timeoutMs: number, message?: string) {
    super(message ?? `TryForm request timed out after ${timeoutMs} ms`);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "TryFormTimeoutError";
    this.timeoutMs = timeoutMs;
  }
}
