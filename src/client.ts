import { TryFormError, TryFormTimeoutError, TryFormValidationError } from "./errors";
import type { FormSchemaInput, FormSchemaV2 } from "./schema-types";
import type {
  CreateEphemeralFormInput,
  CreateEphemeralFormOptions,
  CreateFormInput,
  CreateWebhookInput,
  EphemeralForm,
  EphemeralFormCreated,
  Form,
  FormDeleted,
  FormStats,
  ListEphemeralFormsParams,
  ListFormsParams,
  ListResponse,
  ListSubmissionsParams,
  ListWebhookDeliveriesParams,
  ListWebhooksParams,
  PresignInput,
  PresignResult,
  PublicFormSchema,
  RequestOptions,
  Submission,
  SubmissionDeleted,
  SubmissionFields,
  SubmitOptions,
  SubmitResult,
  TryFormFileReference,
  UpdateFormInput,
  UpdateWebhookInput,
  UploadBody,
  UploadFileOptions,
  Webhook,
  WebhookDeleted,
  WebhookDelivery,
  WebhookWithSecret,
  Workspace,
} from "./types";

export const DEFAULT_API_URL = "https://api.tryform.io/v1";
export const DEFAULT_FORM_URL = "https://tryform.io";
export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_RETRIES = 2;
/** Default timeout for the `PUT` to storage in `uploads.uploadFile`. */
export const DEFAULT_UPLOAD_TIMEOUT_MS = 300_000;

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface TryFormConfig {
  /**
   * Workspace API key (`tf_live_…`), needed for the `/v1/*` REST API. Falls back to the
   * `TRYFORM_API_KEY` environment variable where `process.env` exists. Public form calls
   * (`forms.getSchema`, `submissions.submit`, `uploads.*`) work without one.
   *
   * Never ship an API key to browsers: it grants access to the whole workspace.
   */
  apiKey?: string;
  /** REST API base URL, including `/v1`. Default `https://api.tryform.io/v1`. */
  apiUrl?: string;
  /** Public form endpoint origin (`/f/:formId`). Default `https://tryform.io`. */
  formUrl?: string;
  /** Per-attempt timeout in milliseconds. Default 10 000. */
  timeoutMs?: number;
  /**
   * Retries for `GET` requests after a network error, timeout, `429` or `5xx`, with exponential
   * backoff and jitter. `POST`, `PATCH` and `DELETE` are never retried. Default 2.
   */
  maxRetries?: number;
  /** Base delay of the retry backoff, in milliseconds. Default 500. */
  retryBaseDelayMs?: number;
  /** Custom `fetch`, e.g. a Cloudflare Service Binding's `fetch` or a test double. */
  fetch?: FetchLike;
  /** Headers added to every TryForm request (not to the storage upload `PUT`). */
  headers?: Record<string, string>;
}

interface InternalRequest {
  base: "api" | "form";
  method: "GET" | "POST" | "PATCH" | "DELETE";
  path: string;
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  options?: RequestOptions;
}

/**
 * The TryForm client.
 *
 * ```ts
 * const tf = new TryForm(process.env.TRYFORM_API_KEY);
 * const { data } = await tf.forms.list({ limit: 10 });
 * ```
 */
export class TryForm {
  readonly forms: FormsResource;
  readonly submissions: SubmissionsResource;
  readonly uploads: UploadsResource;
  readonly webhooks: WebhooksResource;
  readonly workspace: WorkspaceResource;
  readonly ephemeralForms: EphemeralFormsResource;

  /** @internal */
  readonly _http: HttpClient;

  constructor(config?: string | TryFormConfig) {
    const resolved: TryFormConfig = typeof config === "string" ? { apiKey: config } : { ...config };
    this._http = new HttpClient(resolved);
    this.forms = new FormsResource(this._http);
    this.submissions = new SubmissionsResource(this._http);
    this.uploads = new UploadsResource(this._http);
    this.webhooks = new WebhooksResource(this._http);
    this.workspace = new WorkspaceResource(this._http);
    this.ephemeralForms = new EphemeralFormsResource(this._http);
  }
}

/** @internal */
export class HttpClient {
  readonly apiKey: string | undefined;
  readonly apiUrl: string;
  readonly formUrl: string;
  readonly timeoutMs: number;
  readonly maxRetries: number;
  readonly retryBaseDelayMs: number;
  readonly fetch: FetchLike;
  readonly headers: Record<string, string>;

  constructor(config: TryFormConfig) {
    const apiKey = config.apiKey ?? readEnvApiKey();
    this.apiKey = apiKey && apiKey.trim() ? apiKey.trim() : undefined;
    this.apiUrl = trimTrailingSlash(config.apiUrl ?? DEFAULT_API_URL);
    this.formUrl = trimTrailingSlash(config.formUrl ?? DEFAULT_FORM_URL);
    this.timeoutMs = nonNegative(config.timeoutMs, DEFAULT_TIMEOUT_MS, "timeoutMs");
    this.maxRetries = Math.floor(nonNegative(config.maxRetries, DEFAULT_MAX_RETRIES, "maxRetries"));
    this.retryBaseDelayMs = nonNegative(config.retryBaseDelayMs, 500, "retryBaseDelayMs");
    const customFetch = config.fetch;
    if (customFetch) {
      this.fetch = customFetch;
    } else if (typeof globalThis.fetch === "function") {
      // Call through globalThis so runtimes that require `this === globalThis` (Workers) are happy.
      this.fetch = (input, init) => globalThis.fetch(input, init);
    } else {
      throw new Error("No global fetch found. Use Node.js 18+ or pass `fetch` to new TryForm({ fetch }).");
    }
    this.headers = { ...config.headers };
  }

  async request<T>(req: InternalRequest): Promise<T> {
    return (await this.requestWithResponse<T>(req)).data;
  }

  /** Like `request`, also returning the `Response` (body already read) for status and headers. */
  async requestWithResponse<T>(req: InternalRequest): Promise<{ data: T; response: Response }> {
    this.assertApiKey(req);
    const url = buildUrl(req.base === "api" ? this.apiUrl : this.formUrl, req.path, req.query);
    const headers = this.buildHeaders(req);
    let body: string | undefined;
    if (req.body !== undefined) {
      headers["Content-Type"] = "application/json";
      body = JSON.stringify(req.body);
    }
    const { response, text } = await this.withRetries(req, url, (timeoutMs) =>
      this.send(url, { method: req.method, headers, body }, timeoutMs, req.options?.signal)
    );
    return { data: parseSuccess<T>(response, text), response };
  }

  /**
   * A `GET` whose successful body is returned unread, as a streaming `Response` (file
   * downloads). The timeout covers the wait for response headers only; the caller's `signal`
   * still aborts the body stream. Error responses are read and thrown as `TryFormError`.
   */
  async requestStream(req: InternalRequest & { method: "GET" }): Promise<Response> {
    this.assertApiKey(req);
    const url = buildUrl(req.base === "api" ? this.apiUrl : this.formUrl, req.path, req.query);
    const headers = this.buildHeaders(req, "*/*");
    const { response } = await this.withRetries(req, url, (timeoutMs) =>
      this.sendStream(url, { method: req.method, headers }, timeoutMs, req.options?.signal)
    );
    return response;
  }

  private assertApiKey(req: InternalRequest): void {
    if (req.base === "api" && !this.apiKey) {
      throw new TryFormError({
        status: 0,
        code: "missing_api_key",
        message:
          "This method calls the TryForm REST API and needs an API key: new TryForm(\"tf_live_…\") or set TRYFORM_API_KEY.",
      });
    }
  }

  private buildHeaders(req: InternalRequest, accept = "application/json"): Record<string, string> {
    const headers: Record<string, string> = {
      Accept: accept,
      ...this.headers,
      ...req.options?.headers,
    };
    if (req.base === "api") headers.Authorization = `Bearer ${this.apiKey}`;
    return headers;
  }

  /** Runs `attemptOnce` with the client's retry policy (GET only) and maps failures to typed errors. */
  private async withRetries(
    req: InternalRequest,
    url: string,
    attemptOnce: (timeoutMs: number) => Promise<{ response: Response; text: string }>
  ): Promise<{ response: Response; text: string }> {
    const retriable = req.method === "GET";
    const maxAttempts = retriable ? this.maxRetries + 1 : 1;
    const timeoutMs = req.options?.timeoutMs ?? this.timeoutMs;

    for (let attempt = 0; ; attempt++) {
      const isLast = attempt + 1 >= maxAttempts;
      let response: Response;
      let text: string;
      try {
        ({ response, text } = await attemptOnce(timeoutMs));
      } catch (error) {
        if (isAbortFromCaller(error, req.options?.signal)) throw error;
        if (!isLast) {
          await sleep(this.backoff(attempt), req.options?.signal);
          continue;
        }
        if (error instanceof TryFormTimeoutError) throw error;
        throw new TryFormError({
          status: 0,
          code: "network_error",
          message: `Request to ${url} failed: ${error instanceof Error ? error.message : String(error)}`,
          cause: error,
        });
      }

      if (response.ok) return { response, text };

      if (!isLast && (response.status === 429 || response.status >= 500)) {
        await sleep(this.backoff(attempt, response.headers.get("retry-after")), req.options?.signal);
        continue;
      }
      throw toError(response, text);
    }
  }

  /** One HTTP attempt with a timeout covering both headers and body. */
  async send(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<{ response: Response; text: string }> {
    if (signal?.aborted) throw signal.reason ?? abortError();
    const controller = new AbortController();
    let timedOut = false;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort(new TryFormTimeoutError(timeoutMs));
          }, timeoutMs)
        : undefined;
    const onAbort = () => controller.abort(signal?.reason ?? abortError());
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await this.fetch(url, { ...init, signal: controller.signal });
      const text = await response.text();
      return { response, text };
    } catch (error) {
      if (timedOut) throw new TryFormTimeoutError(timeoutMs);
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
    }
  }

  /**
   * One HTTP attempt. A successful response comes back with its body unread (`text` is empty):
   * the timeout covers the wait for headers, and afterwards only the caller's `signal` can abort
   * the body stream. An error response's body (a small JSON envelope) is read within the timeout.
   */
  async sendStream(
    url: string,
    init: RequestInit,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<{ response: Response; text: string }> {
    if (signal?.aborted) throw signal.reason ?? abortError();
    const controller = new AbortController();
    let timedOut = false;
    const timer =
      timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true;
            controller.abort(new TryFormTimeoutError(timeoutMs));
          }, timeoutMs)
        : undefined;
    const onAbort = () => controller.abort(signal?.reason ?? abortError());
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      const response = await this.fetch(url, { ...init, signal: controller.signal });
      // Keep `onAbort` attached on success so the caller's signal still cancels the body.
      if (response.ok) return { response, text: "" };
      const text = await response.text();
      signal?.removeEventListener("abort", onAbort);
      return { response, text };
    } catch (error) {
      signal?.removeEventListener("abort", onAbort);
      if (timedOut) throw new TryFormTimeoutError(timeoutMs);
      throw error;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }

  backoff(attempt: number, retryAfter?: string | null): number {
    const fromHeader = parseRetryAfter(retryAfter);
    if (fromHeader !== undefined) return Math.min(fromHeader, 30_000);
    const exponential = Math.min(this.retryBaseDelayMs * 2 ** attempt, 8_000);
    // Full jitter in [50%, 100%] of the exponential delay.
    return exponential / 2 + Math.random() * (exponential / 2);
  }
}

// ---------------------------------------------------------------------------
// Resources
// ---------------------------------------------------------------------------

class WorkspaceResource {
  constructor(private readonly http: HttpClient) {}

  /** `GET /v1/workspace`: the workspace, plan and API key behind the current key. */
  async get(options?: RequestOptions): Promise<Workspace> {
    return this.http.request({ base: "api", method: "GET", path: "/workspace", options });
  }
}

class FormsResource {
  constructor(private readonly http: HttpClient) {}

  /** `GET /v1/forms` */
  async list(params?: ListFormsParams, options?: RequestOptions): Promise<ListResponse<Form>> {
    return this.http.request({ base: "api", method: "GET", path: "/forms", query: { ...params }, options });
  }

  /** `GET /v1/forms/{formId}`, including `fields_schema`. */
  async get(formId: string, options?: RequestOptions): Promise<Form> {
    return this.http.request({ base: "api", method: "GET", path: `/forms/${seg(formId, "formId")}`, options });
  }

  /** `POST /v1/forms` */
  async create(input: CreateFormInput, options?: RequestOptions): Promise<Form> {
    return this.http.request({ base: "api", method: "POST", path: "/forms", body: input, options });
  }

  /** `PATCH /v1/forms/{formId}` */
  async update(formId: string, input: UpdateFormInput, options?: RequestOptions): Promise<Form> {
    return this.http.request({
      base: "api",
      method: "PATCH",
      path: `/forms/${seg(formId, "formId")}`,
      body: input,
      options,
    });
  }

  /** `DELETE /v1/forms/{formId}` */
  async delete(formId: string, options?: RequestOptions): Promise<FormDeleted> {
    return this.http.request({ base: "api", method: "DELETE", path: `/forms/${seg(formId, "formId")}`, options });
  }

  /** `GET /v1/forms/{formId}/stats` */
  async stats(formId: string, options?: RequestOptions): Promise<FormStats> {
    return this.http.request({
      base: "api",
      method: "GET",
      path: `/forms/${seg(formId, "formId")}/stats`,
      options,
    });
  }

  /**
   * Replaces the form's schema: `PATCH /v1/forms/{formId}` with `{ fields_schema }`. Pass the
   * output of `zodToTryFormSchema` from `tryform/zod`. Returns the form with the normalised schema.
   */
  async sync(formId: string, schema: FormSchemaV2 | FormSchemaInput, options?: RequestOptions): Promise<Form> {
    if (!schema || typeof schema !== "object" || Array.isArray(schema)) {
      throw new TypeError("forms.sync expects a FormSchemaV2 object");
    }
    return this.update(formId, { fields_schema: schema }, options);
  }

  /**
   * Public schema and metadata of an active form: `GET {formUrl}/f/{formId}/schema`.
   * No API key needed.
   */
  async getSchema(formId: string, options?: RequestOptions): Promise<PublicFormSchema> {
    return this.http.request({
      base: "form",
      method: "GET",
      path: `/f/${seg(formId, "formId")}/schema`,
      options,
    });
  }
}

class SubmissionsResource {
  constructor(private readonly http: HttpClient) {}

  /** `GET /v1/forms/{formId}/submissions` */
  async list(formId: string, params?: ListSubmissionsParams, options?: RequestOptions): Promise<ListResponse<Submission>> {
    return this.http.request({
      base: "api",
      method: "GET",
      path: `/forms/${seg(formId, "formId")}/submissions`,
      query: { ...params },
      options,
    });
  }

  /** `GET /v1/forms/{formId}/submissions/{submissionId}` */
  async get(formId: string, submissionId: string, options?: RequestOptions): Promise<Submission> {
    return this.http.request({
      base: "api",
      method: "GET",
      path: `/forms/${seg(formId, "formId")}/submissions/${seg(submissionId, "submissionId")}`,
      options,
    });
  }

  /** `DELETE /v1/forms/{formId}/submissions/{submissionId}` */
  async delete(formId: string, submissionId: string, options?: RequestOptions): Promise<SubmissionDeleted> {
    return this.http.request({
      base: "api",
      method: "DELETE",
      path: `/forms/${seg(formId, "formId")}/submissions/${seg(submissionId, "submissionId")}`,
      options,
    });
  }

  /**
   * Submits answers to the public form endpoint: `POST {formUrl}/f/{formId}` as JSON.
   * No API key needed. Never retried automatically.
   *
   * @throws {TryFormValidationError} on `422` (forms with `strictValidation`), with `fieldErrors`.
   * @throws {TryFormError} for other failures (`403 turnstile_failed`, `429 rate_limited`, …).
   */
  async submit(formId: string, fields: SubmissionFields, options: SubmitOptions = {}): Promise<SubmitResult> {
    if (!fields || typeof fields !== "object" || Array.isArray(fields)) {
      throw new TypeError("submissions.submit expects an object of answers keyed by Field Key");
    }
    const body: Record<string, unknown> = { ...fields };
    if (options.subject !== undefined) body._subject = options.subject;
    if (options.replyTo !== undefined) body._replyto = options.replyTo;
    if (options.renderTimestamp !== undefined) body._fz_ts = options.renderTimestamp;
    if (options.turnstileToken !== undefined) body["cf-turnstile-response"] = options.turnstileToken;

    const query: Record<string, string | undefined> = {};
    if (options.utm) {
      for (const key of UTM_KEYS) {
        const value = options.utm[key];
        if (typeof value === "string" && value.trim()) query[key] = value;
      }
    }
    if (options.isTest) query.test = "true";

    return this.http.request({
      base: "form",
      method: "POST",
      path: `/f/${seg(formId, "formId")}`,
      query,
      body,
      options,
    });
  }
}

const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"] as const;

class UploadsResource {
  constructor(private readonly http: HttpClient) {}

  /**
   * Reserves storage and returns a presigned `PUT` URL: `POST {formUrl}/f/{formId}/presign`.
   * No API key needed. The form must allow file uploads.
   */
  async presign(formId: string, input: PresignInput, options?: RequestOptions): Promise<PresignResult> {
    if (!input?.filename || !input.filename.trim()) {
      throw new TypeError("uploads.presign requires a filename");
    }
    if (!Number.isSafeInteger(input.size) || input.size <= 0) {
      throw new TypeError("uploads.presign requires `size` as a positive integer number of bytes");
    }
    const body: Record<string, unknown> = { filename: input.filename, size: input.size };
    if (input.type) body.type = input.type;
    return this.http.request({
      base: "form",
      method: "POST",
      path: `/f/${seg(formId, "formId")}/presign`,
      body,
      options,
    });
  }

  /**
   * Presigns, uploads the bytes straight to storage with `PUT`, and returns the file reference
   * to put in `submissions.submit(...)` under the file field's key.
   *
   * ```ts
   * const resume = await tf.uploads.uploadFile(formId, file);
   * await tf.submissions.submit(formId, { name: "Ada", resume });
   * ```
   */
  async uploadFile(formId: string, file: UploadBody, options: UploadFileOptions = {}): Promise<TryFormFileReference> {
    const isBlob = typeof Blob !== "undefined" && file instanceof Blob;
    const filename = options.filename ?? (isBlob ? (file as Blob & { name?: string }).name : undefined);
    if (!filename) {
      throw new TypeError("uploads.uploadFile needs `filename` unless the body is a File with a name");
    }
    const size = isBlob ? (file as Blob).size : (file as ArrayBuffer | ArrayBufferView).byteLength;
    if (typeof size !== "number") {
      throw new TypeError("uploads.uploadFile expects a Blob, File, ArrayBuffer or typed array");
    }
    const type = options.type || (isBlob ? (file as Blob).type : "") || "application/octet-stream";

    const presign = await this.presign(formId, { filename, size, type }, options);

    const body = (
      isBlob
        ? (file as Blob)
        : ArrayBuffer.isView(file)
          ? new Uint8Array(file.buffer, file.byteOffset, file.byteLength)
          : new Uint8Array(file as ArrayBuffer)
    ) as BodyInit;

    let result: { response: Response; text: string };
    try {
      // Storage checks Content-Type and Content-Length against the presigned values, so send
      // exactly those and nothing TryForm-specific (no API key, no custom headers).
      result = await this.http.send(
        presign.upload_url,
        { method: "PUT", headers: { "Content-Type": type }, body },
        options.timeoutMs ?? DEFAULT_UPLOAD_TIMEOUT_MS,
        options.signal
      );
    } catch (error) {
      if (error instanceof TryFormTimeoutError || isAbortFromCaller(error, options.signal)) throw error;
      throw new TryFormError({
        status: 0,
        code: "upload_failed",
        message: `Upload to storage failed: ${error instanceof Error ? error.message : String(error)}`,
        cause: error,
      });
    }
    if (!result.response.ok) {
      throw new TryFormError({
        status: result.response.status,
        code: "upload_failed",
        message: `Upload to storage failed with HTTP ${result.response.status}`,
        details: result.text ? result.text.slice(0, 2_000) : undefined,
      });
    }

    return { _type: "file", key: presign.key, name: filename, size, type };
  }
}

class WebhooksResource {
  constructor(private readonly http: HttpClient) {}

  /** `GET /v1/webhooks` */
  async list(params?: ListWebhooksParams, options?: RequestOptions): Promise<ListResponse<Webhook>> {
    return this.http.request({ base: "api", method: "GET", path: "/webhooks", query: { ...params }, options });
  }

  /** `GET /v1/webhooks/{webhookId}` */
  async get(webhookId: string, options?: RequestOptions): Promise<Webhook> {
    return this.http.request({ base: "api", method: "GET", path: `/webhooks/${seg(webhookId, "webhookId")}`, options });
  }

  /** `POST /v1/webhooks`. The response carries the signing `secret`, shown only this once. */
  async create(input: CreateWebhookInput, options?: RequestOptions): Promise<WebhookWithSecret> {
    return this.http.request({ base: "api", method: "POST", path: "/webhooks", body: input, options });
  }

  /** `PATCH /v1/webhooks/{webhookId}` */
  async update(webhookId: string, input: UpdateWebhookInput, options?: RequestOptions): Promise<Webhook> {
    return this.http.request({
      base: "api",
      method: "PATCH",
      path: `/webhooks/${seg(webhookId, "webhookId")}`,
      body: input,
      options,
    });
  }

  /** `DELETE /v1/webhooks/{webhookId}` */
  async delete(webhookId: string, options?: RequestOptions): Promise<WebhookDeleted> {
    return this.http.request({
      base: "api",
      method: "DELETE",
      path: `/webhooks/${seg(webhookId, "webhookId")}`,
      options,
    });
  }

  /** `GET /v1/webhooks/{webhookId}/deliveries`, with the captured request and response. */
  async listDeliveries(
    webhookId: string,
    params?: ListWebhookDeliveriesParams,
    options?: RequestOptions
  ): Promise<ListResponse<WebhookDelivery>> {
    return this.http.request({
      base: "api",
      method: "GET",
      path: `/webhooks/${seg(webhookId, "webhookId")}/deliveries`,
      query: { ...params },
      options,
    });
  }

  /**
   * Re-sends a delivery's event as a new delivery:
   * `POST /v1/webhooks/{webhookId}/deliveries/{deliveryId}/replay`. Returns the new delivery,
   * whose `replayed_from_id` is the original. Needs `webhooks:write`.
   */
  async replayDelivery(webhookId: string, deliveryId: string, options?: RequestOptions): Promise<WebhookDelivery> {
    return this.http.request({
      base: "api",
      method: "POST",
      path: `/webhooks/${seg(webhookId, "webhookId")}/deliveries/${seg(deliveryId, "deliveryId")}/replay`,
      options,
    });
  }
}

class EphemeralFormsResource {
  constructor(private readonly http: HttpClient) {}

  /**
   * `POST /v1/ephemeral-forms`: creates a one-time form link for a single respondent. Needs
   * `ephemeral:write`. Share `url` with the respondent; it is only returned here.
   *
   * Pass `idempotencyKey` to make retries safe: the same key returns the original request
   * (`replayed: true`) instead of creating another. Like every `POST`, the SDK never retries
   * this call on its own.
   *
   * @throws {TryFormError} `422` (`invalid_schema`, `ttl_out_of_range`, …), `429 limit_reached`, …
   */
  async create(input: CreateEphemeralFormInput, options: CreateEphemeralFormOptions = {}): Promise<EphemeralFormCreated> {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new TypeError("ephemeralForms.create expects an input object");
    }
    if (typeof input.title !== "string" || !input.title.trim()) {
      throw new TypeError("ephemeralForms.create requires a title");
    }
    const sources = (["fields", "steps", "schema"] as const).filter((key) => input[key] !== undefined);
    if (sources.length !== 1) {
      throw new TypeError("ephemeralForms.create needs exactly one of `fields`, `steps` or `schema`");
    }
    if (input.expires_in_seconds !== undefined && input.expires_at !== undefined) {
      throw new TypeError("ephemeralForms.create accepts `expires_in_seconds` or `expires_at`, not both");
    }

    const { idempotencyKey, ...requestOptions } = options;
    if (idempotencyKey !== undefined) {
      if (typeof idempotencyKey !== "string" || !/^[\x20-\x7e]{1,128}$/.test(idempotencyKey)) {
        throw new TypeError("idempotencyKey must be 1-128 printable ASCII characters");
      }
      requestOptions.headers = { ...requestOptions.headers, "Idempotency-Key": idempotencyKey };
    }

    const { data, response } = await this.http.requestWithResponse<Omit<EphemeralFormCreated, "replayed">>({
      base: "api",
      method: "POST",
      path: "/ephemeral-forms",
      body: input,
      options: requestOptions,
    });
    const replayed =
      response.status === 200 || response.headers.get("idempotent-replayed")?.toLowerCase() === "true";
    return { ...data, replayed };
  }

  /**
   * `GET /v1/ephemeral-forms/{id}`. Once `completed`, `response` holds the typed answers and
   * `files` the uploads. `url` is always `null` here. Needs `ephemeral:read`.
   */
  async get(id: string, options?: RequestOptions): Promise<EphemeralForm> {
    return this.http.request({ base: "api", method: "GET", path: `/ephemeral-forms/${seg(id, "id")}`, options });
  }

  /** `GET /v1/ephemeral-forms`, newest first. Needs `ephemeral:read`. */
  async list(params?: ListEphemeralFormsParams, options?: RequestOptions): Promise<ListResponse<EphemeralForm>> {
    return this.http.request({ base: "api", method: "GET", path: "/ephemeral-forms", query: { ...params }, options });
  }

  /**
   * `POST /v1/ephemeral-forms/{id}/cancel`: the link stops working at once and the
   * `ephemeral.cancelled` callback is sent. Needs `ephemeral:write`.
   *
   * @throws {TryFormError} `404 not_found`, or `409 not_pending` when the request is already
   *   completed, expired or cancelled (`details.status` says which).
   */
  async cancel(id: string, options?: RequestOptions): Promise<EphemeralForm> {
    return this.http.request({
      base: "api",
      method: "POST",
      path: `/ephemeral-forms/${seg(id, "id")}/cancel`,
      options,
    });
  }

  /**
   * `GET /v1/ephemeral-forms/{id}/files/{fileKey}`: streams an uploaded file. Pass a file's
   * `file_key` from `files`. Returns the standard `Response` with the body unread: use
   * `.arrayBuffer()`, `.blob()` or pipe `.body` onward. `timeoutMs` covers the wait for
   * headers only. Needs `ephemeral:read`.
   *
   * @throws {TryFormError} `404 not_found`, or `410 file_retention_expired` once the file's
   *   retention period ended.
   */
  async downloadFile(id: string, fileKey: string, options?: RequestOptions): Promise<Response> {
    return this.http.requestStream({
      base: "api",
      method: "GET",
      path: `/ephemeral-forms/${seg(id, "id")}/files/${seg(fileKey, "fileKey")}`,
      options,
    });
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function readEnvApiKey(): string | undefined {
  try {
    const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
    return env?.TRYFORM_API_KEY;
  } catch {
    return undefined;
  }
}

function trimTrailingSlash(url: string): string {
  return url.replace(/\/+$/, "");
}

function nonNegative(value: number | undefined, fallback: number, name: string): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`${name} must be a non-negative number`);
  }
  return value;
}

function seg(value: string, name: string): string {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`${name} is required`);
  }
  return encodeURIComponent(value);
}

function buildUrl(base: string, path: string, query?: InternalRequest["query"]): string {
  const url = `${base}${path}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    params.append(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

function parseSuccess<T>(response: Response, text: string): T {
  if (!text) return undefined as T;
  try {
    return JSON.parse(text) as T;
  } catch (cause) {
    throw new TryFormError({
      status: response.status,
      code: "invalid_response",
      message: `TryForm returned a non-JSON response (HTTP ${response.status})`,
      requestId: response.headers.get("x-request-id") ?? undefined,
      details: text.slice(0, 2_000),
      cause,
    });
  }
}

const STATUS_CODES: Record<number, string> = {
  400: "bad_request",
  401: "unauthorized",
  403: "forbidden",
  404: "not_found",
  405: "method_not_allowed",
  409: "conflict",
  413: "payload_too_large",
  415: "unsupported_content_type",
  422: "unprocessable_entity",
  429: "rate_limited",
};

/**
 * Maps an error response to a typed error. Handles the REST envelope
 * `{ error: { code, message, details?, required_scope? } }`, the form endpoint's
 * `{ ok: false, error: { code, message }, fieldErrors? }` and the presign / schema shape
 * `{ ok: false, error: "message", code? }`.
 */
export function toError(response: Response, text: string): TryFormError {
  const requestId = response.headers.get("x-request-id") ?? undefined;
  const status = response.status;
  let parsed: unknown;
  try {
    parsed = text ? JSON.parse(text) : undefined;
  } catch {
    parsed = undefined;
  }
  const body = isRecord(parsed) ? parsed : undefined;
  const fallbackCode = STATUS_CODES[status] ?? (status >= 500 ? "server_error" : "http_error");

  let code = fallbackCode;
  let message = `TryForm request failed with HTTP ${status}`;
  let details: unknown;

  if (body) {
    const err = body.error;
    if (isRecord(err)) {
      if (typeof err.code === "string") code = err.code;
      if (typeof err.message === "string") message = err.message;
      const extra: Record<string, unknown> = {};
      if (err.details !== undefined) extra.details = err.details;
      if (err.required_scope !== undefined) extra.required_scope = err.required_scope;
      if (Object.keys(extra).length === 1 && "details" in extra) details = extra.details;
      else if (Object.keys(extra).length > 0) details = extra;
    } else if (typeof err === "string") {
      message = err;
      if (typeof body.code === "string") code = body.code;
    }

    if (status === 422 && isRecord(body.fieldErrors)) {
      const fieldErrors: Record<string, string> = {};
      for (const [key, value] of Object.entries(body.fieldErrors)) fieldErrors[key] = String(value);
      return new TryFormValidationError({
        message,
        fieldErrors,
        ...(requestId !== undefined ? { requestId } : {}),
        ...(details !== undefined ? { details } : {}),
      });
    }
  } else if (text) {
    details = text.slice(0, 2_000);
  }

  return new TryFormError({
    status,
    code,
    message,
    ...(requestId !== undefined ? { requestId } : {}),
    ...(details !== undefined ? { details } : {}),
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseRetryAfter(value: string | null | undefined): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(value);
  if (Number.isFinite(date)) return Math.max(0, date - Date.now());
  return undefined;
}

function isAbortFromCaller(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted) && !(error instanceof TryFormTimeoutError);
}

function abortError(): Error {
  const error = new Error("The operation was aborted");
  error.name = "AbortError";
  return error;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason ?? abortError());
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? abortError());
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
