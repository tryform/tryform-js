import { describe, expect, it } from "vitest";
import {
  TryForm,
  TryFormError,
  TryFormTimeoutError,
  TryFormValidationError,
  type FormSchemaV2,
} from "../src/index";
import { TryFormError as ErrorsEntryTryFormError } from "../src/errors";
import { File as NodeFile } from "node:buffer";

// `File` is only a global from Node.js 20; Node 18 has it in node:buffer.
const FileCtor: typeof File = (globalThis.File ?? NodeFile) as typeof File;

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
  rawBody: BodyInit | null | undefined;
}

type Responder = (call: Call, index: number) => Response | Promise<Response>;

function json(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function mockFetch(...responders: Responder[]) {
  const calls: Call[] = [];
  const fetch = async (input: string, init: RequestInit = {}) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, key) => (headers[key] = value));
    let body: unknown;
    if (typeof init.body === "string") {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call: Call = { url: input, method: init.method ?? "GET", headers, body, rawBody: init.body };
    calls.push(call);
    const responder = responders[Math.min(calls.length - 1, responders.length - 1)];
    if (!responder) throw new Error("no responder");
    return responder(call, calls.length - 1);
  };
  return { fetch, calls };
}

const KEY = "tf_live_test_123";
const client = (fetch: ReturnType<typeof mockFetch>["fetch"], extra: Record<string, unknown> = {}) =>
  new TryForm({ apiKey: KEY, fetch, retryBaseDelayMs: 1, ...extra });

describe("configuration and auth", () => {
  it("accepts the string shorthand and sends a Bearer token to the REST API", async () => {
    const { fetch, calls } = mockFetch(() => json({ object: "list", data: [], has_more: false, next_cursor: null }));
    const tf = new TryForm({ apiKey: KEY, fetch });
    await tf.forms.list({ limit: 10, status: "active" });
    expect(calls[0]!.url).toBe("https://api.tryform.io/v1/forms?limit=10&status=active");
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(calls[0]!.headers.accept).toBe("application/json");

    const shorthand = new TryForm(KEY);
    expect(shorthand._http.apiKey).toBe(KEY);
    expect(shorthand._http.apiUrl).toBe("https://api.tryform.io/v1");
    expect(shorthand._http.formUrl).toBe("https://tryform.io");
    expect(shorthand._http.timeoutMs).toBe(10_000);
    expect(shorthand._http.maxRetries).toBe(2);
  });

  it("uses custom apiUrl, formUrl and headers, trimming trailing slashes", async () => {
    const { fetch, calls } = mockFetch(() => json({}));
    const tf = new TryForm({
      apiKey: KEY,
      fetch,
      apiUrl: "http://localhost:8787/v1/",
      formUrl: "http://localhost:5173/",
      headers: { "x-trace": "abc" },
    });
    await tf.workspace.get();
    await tf.forms.getSchema("frm_1");
    expect(calls[0]!.url).toBe("http://localhost:8787/v1/workspace");
    expect(calls[0]!.headers["x-trace"]).toBe("abc");
    expect(calls[1]!.url).toBe("http://localhost:5173/f/frm_1/schema");
  });

  it("refuses /v1 calls without an API key before any request", async () => {
    const { fetch, calls } = mockFetch(() => json({}));
    const previous = process.env.TRYFORM_API_KEY;
    delete process.env.TRYFORM_API_KEY;
    try {
      const tf = new TryForm({ fetch });
      const error = await tf.forms.list().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(TryFormError);
      expect((error as TryFormError).code).toBe("missing_api_key");
      await expect(tf.webhooks.replayDelivery("whk_1", "dlv_1")).rejects.toMatchObject({ code: "missing_api_key" });
      expect(calls).toHaveLength(0);
    } finally {
      if (previous !== undefined) process.env.TRYFORM_API_KEY = previous;
    }
  });

  it("allows public form endpoints without an API key and never sends Authorization there", async () => {
    const { fetch, calls } = mockFetch(
      () => json({ id: "frm_1", title: "Contact", fields: [], steps: [], layout: "classic" }),
      () => json({ ok: true, id: "sub_1", is_test: false }, 201),
      () => json({ ok: true, upload_url: "https://r2.example/u", key: "uploads/k", filename: "a.txt", size: 3, expires_in: 900 })
    );
    const tf = new TryForm({ fetch, apiKey: "" });
    await tf.forms.getSchema("frm_1");
    await tf.submissions.submit("frm_1", { name: "Ada" });
    await tf.uploads.presign("frm_1", { filename: "a.txt", size: 3, type: "text/plain" });
    expect(calls).toHaveLength(3);
    for (const call of calls) expect(call.headers.authorization).toBeUndefined();

    // Even with a key configured, public calls don't leak it.
    const keyed = mockFetch(() => json({ ok: true, id: "sub_2", is_test: false }, 201));
    await client(keyed.fetch).submissions.submit("frm_1", { a: 1 });
    expect(keyed.calls[0]!.headers.authorization).toBeUndefined();
  });

  it("reads TRYFORM_API_KEY from the environment", () => {
    const previous = process.env.TRYFORM_API_KEY;
    process.env.TRYFORM_API_KEY = "tf_live_env";
    try {
      expect(new TryForm({ fetch: mockFetch().fetch })._http.apiKey).toBe("tf_live_env");
    } finally {
      if (previous === undefined) delete process.env.TRYFORM_API_KEY;
      else process.env.TRYFORM_API_KEY = previous;
    }
  });

  it("rejects invalid numeric options", () => {
    expect(() => new TryForm({ fetch: mockFetch().fetch, timeoutMs: -1 })).toThrow(TypeError);
    expect(() => new TryForm({ fetch: mockFetch().fetch, maxRetries: Number.NaN })).toThrow(TypeError);
  });
});

describe("errors", () => {
  it("maps the REST error envelope to TryFormError with requestId and details", async () => {
    const { fetch } = mockFetch(() =>
      json(
        { error: { code: "insufficient_scope", message: "Needs forms:write", required_scope: "forms:write" } },
        403,
        { "x-request-id": "req_abc" }
      )
    );
    const error = (await client(fetch).forms.create({ name: "X" }).catch((e: unknown) => e)) as TryFormError;
    expect(error).toBeInstanceOf(TryFormError);
    expect(error).toBeInstanceOf(ErrorsEntryTryFormError);
    expect(error.name).toBe("TryFormError");
    expect(error.status).toBe(403);
    expect(error.code).toBe("insufficient_scope");
    expect(error.message).toBe("Needs forms:write");
    expect(error.requestId).toBe("req_abc");
    expect(error.details).toEqual({ required_scope: "forms:write" });
  });

  it("parses 422 with fieldErrors into TryFormValidationError", async () => {
    const { fetch } = mockFetch(() =>
      json(
        {
          ok: false,
          error: { code: "validation_failed", message: "Please fix the highlighted fields." },
          fieldErrors: { email: "Please enter a valid email address.", plan: "Please select a valid option." },
        },
        422
      )
    );
    const error = (await client(fetch).submissions.submit("frm_1", { email: "nope" }).catch((e: unknown) => e)) as TryFormValidationError;
    expect(error).toBeInstanceOf(TryFormValidationError);
    expect(error).toBeInstanceOf(TryFormError);
    expect(error.name).toBe("TryFormValidationError");
    expect(error.status).toBe(422);
    expect(error.code).toBe("validation_failed");
    expect(error.fieldErrors).toEqual({
      email: "Please enter a valid email address.",
      plan: "Please select a valid option.",
    });
  });

  it("keeps a 422 without fieldErrors (presign limits) as a plain TryFormError", async () => {
    const { fetch } = mockFetch(() => json({ ok: false, error: "File uploads are not enabled for this form" }, 422));
    const error = (await client(fetch)
      .uploads.presign("frm_1", { filename: "a.pdf", size: 10 })
      .catch((e: unknown) => e)) as TryFormError;
    expect(error).toBeInstanceOf(TryFormError);
    expect(error).not.toBeInstanceOf(TryFormValidationError);
    expect(error.status).toBe(422);
    expect(error.code).toBe("unprocessable_entity");
    expect(error.message).toBe("File uploads are not enabled for this form");
  });

  it("uses the top-level code of form-endpoint 403s", async () => {
    const { fetch } = mockFetch(() => json({ ok: false, code: "form_closed", error: "This form is closed" }, 403));
    await expect(client(fetch).uploads.presign("frm_1", { filename: "a", size: 1 })).rejects.toMatchObject({
      status: 403,
      code: "form_closed",
      message: "This form is closed",
    });
  });

  it("handles non-JSON error bodies", async () => {
    const { fetch } = mockFetch(() => new Response("<html>Bad gateway</html>", { status: 400 }));
    await expect(client(fetch).forms.create({ name: "x" })).rejects.toMatchObject({
      status: 400,
      code: "bad_request",
      details: "<html>Bad gateway</html>",
    });
  });

  it("times out with TryFormTimeoutError", async () => {
    const fetch = (_url: string, init: RequestInit = {}) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    const tf = new TryForm({ apiKey: KEY, fetch, timeoutMs: 20, maxRetries: 0 });
    const error = (await tf.forms.get("frm_1").catch((e: unknown) => e)) as TryFormTimeoutError;
    expect(error).toBeInstanceOf(TryFormTimeoutError);
    expect(error.timeoutMs).toBe(20);
    await expect(tf.forms.create({ name: "x" }, { timeoutMs: 5 })).rejects.toMatchObject({ timeoutMs: 5 });
  });

  it("propagates a caller's abort without retrying", async () => {
    let attempts = 0;
    const fetch = (_url: string, init: RequestInit = {}) => {
      attempts++;
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      });
    };
    const controller = new AbortController();
    const tf = new TryForm({ apiKey: KEY, fetch, retryBaseDelayMs: 1 });
    const pending = tf.forms.get("frm_1", { signal: controller.signal });
    controller.abort(new Error("stop"));
    await expect(pending).rejects.toThrow("stop");
    expect(attempts).toBe(1);
  });
});

describe("retries", () => {
  it("retries GET on 503 and 429, then succeeds", async () => {
    const { fetch, calls } = mockFetch(
      () => json({ error: { code: "unavailable", message: "busy" } }, 503),
      () => json({ error: { code: "rate_limited", message: "slow down" } }, 429, { "retry-after": "0" }),
      () => json({ id: "frm_1", object: "form" })
    );
    await expect(client(fetch).forms.get("frm_1")).resolves.toMatchObject({ id: "frm_1" });
    expect(calls).toHaveLength(3);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
  });

  it("retries GET after a network error", async () => {
    const { fetch, calls } = mockFetch(
      () => {
        throw new TypeError("fetch failed");
      },
      () => json({ object: "list", data: [], has_more: false, next_cursor: null })
    );
    await client(fetch).webhooks.list();
    expect(calls).toHaveLength(2);
  });

  it("stops after maxRetries and throws the last error", async () => {
    const { fetch, calls } = mockFetch(() => json({ error: { code: "server_error", message: "boom" } }, 500));
    await expect(client(fetch, { maxRetries: 1 }).forms.list()).rejects.toMatchObject({ status: 500, code: "server_error" });
    expect(calls).toHaveLength(2);
  });

  it("wraps a final network error in TryFormError(network_error)", async () => {
    const { fetch, calls } = mockFetch(() => {
      throw new TypeError("fetch failed");
    });
    await expect(client(fetch, { maxRetries: 0 }).forms.list()).rejects.toMatchObject({ status: 0, code: "network_error" });
    expect(calls).toHaveLength(1);
  });

  it.each([
    ["POST submissions.submit", (tf: TryForm) => tf.submissions.submit("frm_1", { a: 1 })],
    ["POST forms.create", (tf: TryForm) => tf.forms.create({ name: "x" })],
    ["PATCH forms.update", (tf: TryForm) => tf.forms.update("frm_1", { name: "x" })],
    ["DELETE forms.delete", (tf: TryForm) => tf.forms.delete("frm_1")],
    ["POST webhooks.replayDelivery", (tf: TryForm) => tf.webhooks.replayDelivery("whk_1", "dlv_1")],
  ])("never retries %s", async (_name, run) => {
    const { fetch, calls } = mockFetch(() => json({ error: { code: "unavailable", message: "busy" } }, 503));
    await expect(run(client(fetch))).rejects.toMatchObject({ status: 503 });
    expect(calls).toHaveLength(1);
  });

  it("never retries a POST after a network error", async () => {
    const { fetch, calls } = mockFetch(() => {
      throw new TypeError("fetch failed");
    });
    await expect(client(fetch).submissions.submit("frm_1", {})).rejects.toMatchObject({ code: "network_error" });
    expect(calls).toHaveLength(1);
  });

  it("does not retry GET on 4xx other than 429", async () => {
    const { fetch, calls } = mockFetch(() => json({ error: { code: "not_found", message: "nope" } }, 404));
    await expect(client(fetch).forms.get("frm_x")).rejects.toMatchObject({ status: 404, code: "not_found" });
    expect(calls).toHaveLength(1);
  });
});

describe("forms", () => {
  const schema: FormSchemaV2 = {
    version: 2,
    title: "Contact",
    layout: "classic",
    direction: "auto",
    theme: { accentColor: "#4F46E5", coverStyle: "none" },
    steps: [{ id: "step_1", title: "Section 1", fields: [{ id: "email", name: "email", type: "email", label: "Email", required: true }] }],
    settings: { strictValidation: true, captureUtm: true },
  };

  it("getSchema reads GET {formUrl}/f/:formId/schema", async () => {
    const payload = {
      id: "frm_1",
      title: "Contact",
      description: null,
      fields: schema.steps[0]!.fields,
      layout: "classic",
      steps: schema.steps,
      settings: { submit_label: "Submit", success_message: "Thanks", strictValidation: true, captureUtm: true },
      honeypot_field: "_gotcha",
      turnstile_required: false,
      turnstile_site_key: null,
      challenge: null,
      allow_file_uploads: true,
      max_file_size_mb: 50,
      allowed_file_types: [],
      ts: "1700000000.sig",
    };
    const { fetch, calls } = mockFetch(() => json(payload));
    const result = await client(fetch).forms.getSchema("frm 1/x");
    expect(calls[0]!.url).toBe("https://tryform.io/f/frm%201%2Fx/schema");
    expect(calls[0]!.method).toBe("GET");
    expect(result.settings.strictValidation).toBe(true);
    expect(result.steps[0]!.fields[0]!.name).toBe("email");
  });

  it("sync PATCHes /v1/forms/:formId with fields_schema", async () => {
    const { fetch, calls } = mockFetch(() => json({ id: "frm_1", object: "form", fields_schema: schema }));
    const form = await client(fetch).forms.sync("frm_1", schema);
    expect(calls[0]!.method).toBe("PATCH");
    expect(calls[0]!.url).toBe("https://api.tryform.io/v1/forms/frm_1");
    expect(calls[0]!.headers["content-type"]).toBe("application/json");
    expect(calls[0]!.body).toEqual({ fields_schema: schema });
    expect(form.fields_schema).toEqual(schema);
    await expect(client(fetch).forms.sync("frm_1", null as unknown as FormSchemaV2)).rejects.toBeInstanceOf(TypeError);
  });

  it("maps CRUD methods to the OpenAPI paths", async () => {
    const { fetch, calls } = mockFetch(() => json({}));
    const tf = client(fetch);
    await tf.forms.get("frm_1");
    await tf.forms.create({ name: "New", fields_schema: { fields: [{ name: "email", type: "email" }] } });
    await tf.forms.update("frm_1", { status: "paused" });
    await tf.forms.delete("frm_1");
    await tf.forms.stats("frm_1");
    await tf.workspace.get();
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET https://api.tryform.io/v1/forms/frm_1",
      "POST https://api.tryform.io/v1/forms",
      "PATCH https://api.tryform.io/v1/forms/frm_1",
      "DELETE https://api.tryform.io/v1/forms/frm_1",
      "GET https://api.tryform.io/v1/forms/frm_1/stats",
      "GET https://api.tryform.io/v1/workspace",
    ]);
    expect(calls[1]!.body).toEqual({ name: "New", fields_schema: { fields: [{ name: "email", type: "email" }] } });
    expect(calls[2]!.body).toEqual({ status: "paused" });
  });
});

describe("submissions", () => {
  it("submit posts JSON to {formUrl}/f/:formId with control fields and UTM", async () => {
    const { fetch, calls } = mockFetch(() => json({ ok: true, id: "sub_1", is_test: true }, 201));
    const result = await client(fetch).submissions.submit(
      "frm_1",
      { name: "Ada", email: "ada@example.com", plan: ["pro"] },
      {
        utm: { utm_source: "newsletter", utm_campaign: "launch", utm_term: " " },
        turnstileToken: "tok",
        subject: "Hello",
        replyTo: "ada@example.com",
        renderTimestamp: "1700000000.sig",
        isTest: true,
      }
    );
    expect(result).toEqual({ ok: true, id: "sub_1", is_test: true });
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    const url = new URL(call.url);
    expect(url.origin + url.pathname).toBe("https://tryform.io/f/frm_1");
    expect(url.searchParams.get("utm_source")).toBe("newsletter");
    expect(url.searchParams.get("utm_campaign")).toBe("launch");
    expect(url.searchParams.has("utm_term")).toBe(false);
    expect(url.searchParams.get("test")).toBe("true");
    expect(call.headers.accept).toBe("application/json");
    expect(call.headers["content-type"]).toBe("application/json");
    expect(call.body).toEqual({
      name: "Ada",
      email: "ada@example.com",
      plan: ["pro"],
      _subject: "Hello",
      _replyto: "ada@example.com",
      _fz_ts: "1700000000.sig",
      "cf-turnstile-response": "tok",
    });
  });

  it("submit without options sends only the answers", async () => {
    const { fetch, calls } = mockFetch(() => json({ ok: true, id: "sub_1", is_test: false }, 201));
    await client(fetch).submissions.submit("frm_1", { name: "Ada" });
    expect(calls[0]!.url).toBe("https://tryform.io/f/frm_1");
    expect(calls[0]!.body).toEqual({ name: "Ada" });
    await expect(client(fetch).submissions.submit("frm_1", [] as unknown as Record<string, unknown>)).rejects.toBeInstanceOf(
      TypeError
    );
  });

  it("maps list/get/delete to the OpenAPI paths", async () => {
    const { fetch, calls } = mockFetch(() => json({}));
    const tf = client(fetch);
    await tf.submissions.list("frm_1", { status: "spam", limit: 5, cursor: "c1", created_after: 1, created_before: 2 });
    await tf.submissions.get("frm_1", "sub_1");
    await tf.submissions.delete("frm_1", "sub_1");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET https://api.tryform.io/v1/forms/frm_1/submissions?status=spam&limit=5&cursor=c1&created_after=1&created_before=2",
      "GET https://api.tryform.io/v1/forms/frm_1/submissions/sub_1",
      "DELETE https://api.tryform.io/v1/forms/frm_1/submissions/sub_1",
    ]);
  });
});

describe("uploads", () => {
  const presignResponse = {
    ok: true,
    upload_url: "https://acct.r2.cloudflarestorage.com/bucket/uploads/frm_1/2026-03-14/abc-cv.pdf?X-Amz-Expires=900&X-Amz-Signature=sig",
    key: "uploads/frm_1/2026-03-14/abc-cv.pdf",
    filename: "cv.pdf",
    size: 5,
    expires_in: 900,
  };

  it("presign posts filename, size and type", async () => {
    const { fetch, calls } = mockFetch(() => json(presignResponse));
    const result = await client(fetch).uploads.presign("frm_1", { filename: "cv.pdf", size: 5, type: "application/pdf" });
    expect(calls[0]!.url).toBe("https://tryform.io/f/frm_1/presign");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.body).toEqual({ filename: "cv.pdf", size: 5, type: "application/pdf" });
    expect(result.key).toBe(presignResponse.key);
    await expect(client(fetch).uploads.presign("frm_1", { filename: "x", size: 0 })).rejects.toBeInstanceOf(TypeError);
    await expect(client(fetch).uploads.presign("frm_1", { filename: " ", size: 1 })).rejects.toBeInstanceOf(TypeError);
  });

  it("uploadFile presigns, PUTs to the presigned URL and returns the file reference", async () => {
    const { fetch, calls } = mockFetch(
      () => json(presignResponse),
      () => new Response(null, { status: 200 })
    );
    const file = new FileCtor([new Uint8Array([1, 2, 3, 4, 5])], "cv.pdf", { type: "application/pdf" });
    const ref = await client(fetch, { headers: { "x-custom": "1" } }).uploads.uploadFile("frm_1", file);
    expect(ref).toEqual({ _type: "file", key: presignResponse.key, name: "cv.pdf", size: 5, type: "application/pdf" });

    expect(calls[0]!.body).toEqual({ filename: "cv.pdf", size: 5, type: "application/pdf" });
    const put = calls[1]!;
    expect(put.method).toBe("PUT");
    expect(put.url).toBe(presignResponse.upload_url);
    expect(put.headers["content-type"]).toBe("application/pdf");
    expect(put.headers.authorization).toBeUndefined();
    expect(put.headers["x-custom"]).toBeUndefined();
    expect(put.rawBody).toBe(file);
  });

  it("uploadFile accepts bytes with an explicit filename and defaults the type", async () => {
    const { fetch, calls } = mockFetch(
      () => json({ ...presignResponse, filename: "data.bin", size: 3 }),
      () => new Response(null, { status: 200 })
    );
    const ref = await client(fetch).uploads.uploadFile("frm_1", new Uint8Array([9, 8, 7]), { filename: "data.bin" });
    expect(ref).toMatchObject({ name: "data.bin", size: 3, type: "application/octet-stream" });
    expect(calls[0]!.body).toEqual({ filename: "data.bin", size: 3, type: "application/octet-stream" });
    expect(calls[1]!.headers["content-type"]).toBe("application/octet-stream");
    await expect(client(fetch).uploads.uploadFile("frm_1", new Uint8Array([1]))).rejects.toBeInstanceOf(TypeError);
  });

  it("uploadFile throws upload_failed when storage rejects the PUT, without retrying", async () => {
    const { fetch, calls } = mockFetch(
      () => json(presignResponse),
      () => new Response("<Error>SignatureDoesNotMatch</Error>", { status: 403 })
    );
    const file = new Blob(["hello"], { type: "text/plain" });
    await expect(client(fetch).uploads.uploadFile("frm_1", file, { filename: "a.txt" })).rejects.toMatchObject({
      status: 403,
      code: "upload_failed",
    });
    expect(calls).toHaveLength(2);
  });

  it("the uploaded reference goes straight into submit", async () => {
    const { fetch, calls } = mockFetch(
      () => json(presignResponse),
      () => new Response(null, { status: 200 }),
      () => json({ ok: true, id: "sub_1", is_test: false }, 201)
    );
    const tf = client(fetch);
    const resume = await tf.uploads.uploadFile("frm_1", new Blob(["hello"], { type: "application/pdf" }), { filename: "cv.pdf" });
    await tf.submissions.submit("frm_1", { name: "Ada", resume });
    expect(calls[2]!.body).toEqual({
      name: "Ada",
      resume: { _type: "file", key: presignResponse.key, name: "cv.pdf", size: 5, type: "application/pdf" },
    });
  });
});

describe("webhooks", () => {
  it("maps endpoint CRUD to the OpenAPI paths", async () => {
    const { fetch, calls } = mockFetch(() => json({}));
    const tf = client(fetch);
    await tf.webhooks.list({ form_id: "frm_1", limit: 2 });
    await tf.webhooks.get("whk_1");
    await tf.webhooks.create({ form_id: "frm_1", url: "https://example.com/hook", event_types: ["submission.created", "submission.spam"] });
    await tf.webhooks.update("whk_1", { status: "disabled" });
    await tf.webhooks.delete("whk_1");
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "GET https://api.tryform.io/v1/webhooks?form_id=frm_1&limit=2",
      "GET https://api.tryform.io/v1/webhooks/whk_1",
      "POST https://api.tryform.io/v1/webhooks",
      "PATCH https://api.tryform.io/v1/webhooks/whk_1",
      "DELETE https://api.tryform.io/v1/webhooks/whk_1",
    ]);
    expect(calls[2]!.body).toEqual({
      form_id: "frm_1",
      url: "https://example.com/hook",
      event_types: ["submission.created", "submission.spam"],
    });
  });

  it("listDeliveries passes limit, cursor and status", async () => {
    const page = { object: "list", data: [{ id: "dlv_1", object: "webhook_delivery", status: "failed" }], has_more: true, next_cursor: "cur_2" };
    const { fetch, calls } = mockFetch(() => json(page));
    const result = await client(fetch).webhooks.listDeliveries("whk_1", { limit: 10, cursor: "cur_1", status: "failed" });
    expect(calls[0]!.url).toBe("https://api.tryform.io/v1/webhooks/whk_1/deliveries?limit=10&cursor=cur_1&status=failed");
    expect(result.next_cursor).toBe("cur_2");
    expect(result.data[0]!.status).toBe("failed");
  });

  it("replayDelivery POSTs to the replay endpoint without a body", async () => {
    const { fetch, calls } = mockFetch(() =>
      json({ id: "dlv_2", object: "webhook_delivery", replayed_from_id: "dlv_1", status: "succeeded" }, 201)
    );
    const delivery = await client(fetch).webhooks.replayDelivery("whk_1", "dlv_1");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe("https://api.tryform.io/v1/webhooks/whk_1/deliveries/dlv_1/replay");
    expect(calls[0]!.rawBody).toBeUndefined();
    expect(calls[0]!.headers["content-type"]).toBeUndefined();
    expect(delivery.replayed_from_id).toBe("dlv_1");
  });

  it("surfaces replay conflicts", async () => {
    const { fetch } = mockFetch(() =>
      json({ error: { code: "delivery_in_progress", message: "The original delivery is still being retried." } }, 409)
    );
    await expect(client(fetch).webhooks.replayDelivery("whk_1", "dlv_1")).rejects.toMatchObject({
      status: 409,
      code: "delivery_in_progress",
    });
  });
});
