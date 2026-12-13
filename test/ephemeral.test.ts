import { describe, expect, expectTypeOf, it } from "vitest";
import {
  TryForm,
  TryFormError,
  type CreateEphemeralFormInput,
  type EphemeralFile,
  type EphemeralForm,
  type EphemeralFormCreated,
  type FormSchemaV2,
} from "../src/index";

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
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
    const body = typeof init.body === "string" ? JSON.parse(init.body) : init.body;
    const call: Call = { url: input, method: init.method ?? "GET", headers, body };
    calls.push(call);
    const responder = responders[Math.min(calls.length - 1, responders.length - 1)];
    if (!responder) throw new Error("no responder");
    return responder(call, calls.length - 1);
  };
  return { fetch, calls };
}

const KEY = "tf_live_test_123";
const API = "https://api.tryform.io/v1";
const client = (fetch: ReturnType<typeof mockFetch>["fetch"]) => new TryForm({ apiKey: KEY, fetch, retryBaseDelayMs: 1 });

const FILE: EphemeralFile = {
  field: "receipt",
  key: "ephemeral/ws_1/eph_1/0f1e2d3c4b5a69788796a5b4c3d2e1f0-receipt.pdf",
  file_key: "0f1e2d3c4b5a69788796a5b4c3d2e1f0-receipt.pdf",
  filename: "receipt.pdf",
  content_type: "application/pdf",
  size: 2048,
  download_path: "/v1/ephemeral-forms/eph_1/files/0f1e2d3c4b5a69788796a5b4c3d2e1f0-receipt.pdf",
};

function ephemeral(overrides: Partial<EphemeralForm> = {}): EphemeralForm {
  return {
    id: "eph_1",
    object: "ephemeral_form",
    status: "pending",
    url: null,
    title: "Approve invoice #4821",
    description: null,
    requester_name: "Billing Agent",
    locale: "ar",
    context: { invoice_id: "inv_4821" },
    prefill: { amount: 1249.5 },
    callback_url: "https://example.com/hooks/tryform",
    expires_at: "2026-12-15T10:00:00.000Z",
    submitted_at: null,
    cancelled_at: null,
    expired_at: null,
    file_retention_at: null,
    webhook_delivery_id: null,
    response: null,
    files: [],
    created_at: "2026-12-14T10:00:00.000Z",
    updated_at: "2026-12-14T10:00:00.000Z",
    ...overrides,
  };
}

const CREATED = {
  ...ephemeral({ url: "https://form.tryform.io/t/eft_abc" }),
  callback_secret: "whsec_generated",
  ignored_prefill_keys: ["unknown_key"],
};

describe("ephemeralForms.create", () => {
  it("POSTs the full body to /v1/ephemeral-forms with Authorization and Idempotency-Key", async () => {
    const { fetch, calls } = mockFetch(() => json(CREATED, 201));
    const input: CreateEphemeralFormInput = {
      title: "Approve invoice #4821",
      description: "Check the amount first.",
      requester_name: "Billing Agent",
      locale: "ar",
      fields: [
        { name: "decision", type: "radio", options: ["approve|Approve", "reject|Reject"], required: true },
        { name: "amount", type: "number", label: "Approved amount" },
      ],
      prefill: { amount: 1249.5, unknown_key: 1 },
      context: { invoice_id: "inv_4821" },
      expires_in_seconds: 86_400,
      file_retention_days: 3,
      callback_url: "https://example.com/hooks/tryform",
    };
    const created = await client(fetch).ephemeralForms.create(input, { idempotencyKey: "invoice-4821" });

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.method).toBe("POST");
    expect(call.url).toBe(`${API}/ephemeral-forms`);
    expect(call.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(call.headers["idempotency-key"]).toBe("invoice-4821");
    expect(call.headers["content-type"]).toBe("application/json");
    expect(call.body).toEqual(input);

    expect(created.replayed).toBe(false);
    expect(created.url).toBe("https://form.tryform.io/t/eft_abc");
    expect(created.callback_secret).toBe("whsec_generated");
    expect(created.ignored_prefill_keys).toEqual(["unknown_key"]);
    expect(created.locale).toBe("ar");
    expectTypeOf(created).toEqualTypeOf<EphemeralFormCreated>();
  });

  it("serialises `steps` and `schema` sources and `expires_at`", async () => {
    const { fetch, calls } = mockFetch(() => json(CREATED, 201));
    const tf = client(fetch);
    await tf.ephemeralForms.create({
      title: "Onboarding",
      steps: [
        { title: "You", fields: [{ name: "full_name", type: "text", required: true }] },
        { title: "Docs", fields: [{ name: "passport", type: "file" }] },
      ],
      expires_at: "2026-12-20T00:00:00.000Z",
      callback_secret: "my-own-signing-secret",
    });
    const schema: FormSchemaV2 = {
      version: 2,
      title: "Survey",
      layout: "stepped",
      direction: "auto",
      theme: { accentColor: "#4F46E5", coverStyle: "none" },
      steps: [{ id: "s1", title: "One", fields: [{ id: "f1", name: "rating", type: "scale", label: "Rating" }] }],
    };
    await tf.ephemeralForms.create({ title: "Survey", schema });

    expect(calls[0]!.body).toMatchObject({
      steps: [{ title: "You" }, { title: "Docs" }],
      expires_at: "2026-12-20T00:00:00.000Z",
      callback_secret: "my-own-signing-secret",
    });
    expect(calls[0]!.body).not.toHaveProperty("fields");
    expect(calls[1]!.body).toEqual({ title: "Survey", schema });
    // No idempotency key unless asked for.
    expect(calls[1]!.headers).not.toHaveProperty("idempotency-key");
  });

  it("flags an idempotent replay (HTTP 200 + Idempotent-Replayed)", async () => {
    const replay = { ...CREATED, callback_secret: undefined, ignored_prefill_keys: undefined };
    const { fetch } = mockFetch(() => json(replay, 200, { "idempotent-replayed": "true" }));
    const result = await client(fetch).ephemeralForms.create(
      { title: "Approve", fields: [{ name: "ok", type: "checkbox" }] },
      { idempotencyKey: "same-key" }
    );
    expect(result.replayed).toBe(true);
    expect(result.id).toBe("eph_1");
    expect(result.url).toBe("https://form.tryform.io/t/eft_abc");
  });

  it("flags a terminal replay with url null", async () => {
    const { fetch } = mockFetch(() => json(ephemeral({ status: "completed", url: null }), 200));
    const result = await client(fetch).ephemeralForms.create(
      { title: "Approve", fields: [{ name: "ok", type: "checkbox" }] },
      { idempotencyKey: "same-key" }
    );
    expect(result).toMatchObject({ replayed: true, status: "completed", url: null });
  });

  it("never retries the POST, even with an idempotency key", async () => {
    const { fetch, calls } = mockFetch(() => json({ error: { code: "internal_error", message: "boom" } }, 503));
    await expect(
      client(fetch).ephemeralForms.create({ title: "x", fields: [] }, { idempotencyKey: "k" })
    ).rejects.toMatchObject({ status: 503, code: "internal_error" });
    expect(calls).toHaveLength(1);
  });

  it("surfaces 422 schema errors as TryFormError with details", async () => {
    const issues = [{ path: "fields[0].type", message: "unknown field type" }];
    const { fetch } = mockFetch(() =>
      json({ error: { code: "invalid_schema", message: "The schema is invalid.", details: { issues } } }, 422)
    );
    const error = (await client(fetch)
      .ephemeralForms.create({ title: "x", fields: [{ name: "a", type: "text" }] })
      .catch((e: unknown) => e)) as TryFormError;
    expect(error).toBeInstanceOf(TryFormError);
    expect(error.status).toBe(422);
    expect(error.code).toBe("invalid_schema");
    expect(error.details).toEqual({ issues });
  });

  it("rejects invalid input before any request", async () => {
    const { fetch, calls } = mockFetch(() => json(CREATED, 201));
    const tf = client(fetch);
    const create = (input: unknown, options?: { idempotencyKey?: string }) =>
      tf.ephemeralForms.create(input as CreateEphemeralFormInput, options);

    await expect(create({ title: "", fields: [] })).rejects.toThrow(/title/);
    await expect(create({ title: "x" })).rejects.toThrow(/exactly one of/);
    await expect(create({ title: "x", fields: [], schema: { version: 2 } })).rejects.toThrow(/exactly one of/);
    await expect(
      create({ title: "x", fields: [], expires_in_seconds: 60, expires_at: "2027-01-01T00:00:00Z" })
    ).rejects.toThrow(/not both/);
    await expect(create({ title: "x", fields: [] }, { idempotencyKey: "" })).rejects.toThrow(/idempotencyKey/);
    await expect(create({ title: "x", fields: [] }, { idempotencyKey: "a".repeat(129) })).rejects.toThrow(/idempotencyKey/);
    await expect(create({ title: "x", fields: [] }, { idempotencyKey: "naïve" })).rejects.toThrow(/idempotencyKey/);
    expect(calls).toHaveLength(0);
  });

  it("types exactly one schema source and one expiry", () => {
    // @ts-expect-error `fields` and `schema` are mutually exclusive.
    const both: CreateEphemeralFormInput = { title: "x", fields: [], schema: { version: 2 } };
    // @ts-expect-error `expires_in_seconds` and `expires_at` are mutually exclusive.
    const twoExpiries: CreateEphemeralFormInput = { title: "x", fields: [], expires_in_seconds: 60, expires_at: "t" };
    // @ts-expect-error locale is `en` or `ar`.
    const badLocale: CreateEphemeralFormInput = { title: "x", fields: [], locale: "fr" };
    expect([both, twoExpiries, badLocale]).toHaveLength(3);
  });
});

describe("ephemeralForms.get", () => {
  it("returns a pending request", async () => {
    const { fetch, calls } = mockFetch(() => json(ephemeral()));
    const form = await client(fetch).ephemeralForms.get("eph_1");
    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe(`${API}/ephemeral-forms/eph_1`);
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(form.status).toBe("pending");
    expect(form.response).toBeNull();
    expect(form.files).toEqual([]);
  });

  it("returns typed answers and filename-only files once completed", async () => {
    const completed = ephemeral({
      status: "completed",
      submitted_at: "2026-12-14T11:00:00.000Z",
      file_retention_at: "2026-12-21T11:00:00.000Z",
      webhook_delivery_id: "dlv_1",
      response: { decision: "approve", amount: 1200, urgent: true, tags: ["a", "b"] },
      files: [FILE],
    });
    const { fetch } = mockFetch(() => json(completed));
    const form = await client(fetch).ephemeralForms.get("eph_1");

    expect(form.status).toBe("completed");
    expect(form.response).toEqual({ decision: "approve", amount: 1200, urgent: true, tags: ["a", "b"] });
    expect(typeof form.response?.amount).toBe("number");
    const file = form.files[0]!;
    expect(file.filename).toBe("receipt.pdf");
    expect(file.file_key).toBe("0f1e2d3c4b5a69788796a5b4c3d2e1f0-receipt.pdf");
    expect(file).not.toHaveProperty("name");
    expectTypeOf<EphemeralFile>().toHaveProperty("filename").toEqualTypeOf<string>();
    // @ts-expect-error ephemeral files carry `filename`, never `name`.
    expect(file.name).toBeUndefined();
  });

  it("escapes the id and surfaces 404 as TryFormError", async () => {
    const { fetch, calls } = mockFetch(() => json({ error: { code: "not_found", message: "Ephemeral form not found." } }, 404));
    const error = (await client(fetch).ephemeralForms.get("eph/../x").catch((e: unknown) => e)) as TryFormError;
    expect(calls).toHaveLength(1); // 404 is not retried
    expect(calls[0]!.url).toBe(`${API}/ephemeral-forms/eph%2F..%2Fx`);
    expect(error).toBeInstanceOf(TryFormError);
    expect(error).toMatchObject({ status: 404, code: "not_found", message: "Ephemeral form not found." });
  });

  it("requires an id", async () => {
    const { fetch } = mockFetch(() => json(ephemeral()));
    await expect(client(fetch).ephemeralForms.get("")).rejects.toBeInstanceOf(TypeError);
  });
});

describe("ephemeralForms.list", () => {
  it("serialises status, limit and cursor and follows next_cursor", async () => {
    const { fetch, calls } = mockFetch(
      () => json({ object: "list", data: [ephemeral({ id: "eph_2" })], has_more: true, next_cursor: "cur_2" }),
      () => json({ object: "list", data: [ephemeral({ id: "eph_1" })], has_more: false, next_cursor: null })
    );
    const tf = client(fetch);
    const ids: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await tf.ephemeralForms.list({ status: "pending", limit: 1, cursor });
      ids.push(...page.data.map((form) => form.id));
      cursor = page.next_cursor ?? undefined;
    } while (cursor);

    expect(ids).toEqual(["eph_2", "eph_1"]);
    expect(calls[0]!.url).toBe(`${API}/ephemeral-forms?status=pending&limit=1`);
    expect(calls[1]!.url).toBe(`${API}/ephemeral-forms?status=pending&limit=1&cursor=cur_2`);
  });

  it("sends no query string without params and retries a 503", async () => {
    const { fetch, calls } = mockFetch(
      () => json({ error: { code: "internal_error", message: "x" } }, 503),
      () => json({ object: "list", data: [], has_more: false, next_cursor: null })
    );
    const page = await client(fetch).ephemeralForms.list();
    expect(page).toEqual({ object: "list", data: [], has_more: false, next_cursor: null });
    expect(calls.map((c) => c.url)).toEqual([`${API}/ephemeral-forms`, `${API}/ephemeral-forms`]);
  });
});

describe("ephemeralForms.cancel", () => {
  it("POSTs to /cancel without a body and returns the cancelled request", async () => {
    const { fetch, calls } = mockFetch(() =>
      json(ephemeral({ status: "cancelled", cancelled_at: "2026-12-14T12:00:00.000Z" }))
    );
    const form = await client(fetch).ephemeralForms.cancel("eph_1");
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toBe(`${API}/ephemeral-forms/eph_1/cancel`);
    expect(calls[0]!.body).toBeUndefined();
    expect(calls[0]!.headers).not.toHaveProperty("content-type");
    expect(form).toMatchObject({ status: "cancelled", cancelled_at: "2026-12-14T12:00:00.000Z" });
  });

  it("surfaces 409 not_pending with its details", async () => {
    const { fetch, calls } = mockFetch(() =>
      json(
        {
          error: {
            code: "not_pending",
            message: "This ephemeral form is already completed.",
            details: { id: "eph_1", status: "completed" },
          },
        },
        409,
        { "x-request-id": "req_409" }
      )
    );
    const error = (await client(fetch).ephemeralForms.cancel("eph_1").catch((e: unknown) => e)) as TryFormError;
    expect(calls).toHaveLength(1);
    expect(error).toBeInstanceOf(TryFormError);
    expect(error).toMatchObject({
      status: 409,
      code: "not_pending",
      requestId: "req_409",
      details: { id: "eph_1", status: "completed" },
    });
  });

  it("surfaces 404", async () => {
    const { fetch } = mockFetch(() => json({ error: { code: "not_found", message: "Ephemeral form not found." } }, 404));
    await expect(client(fetch).ephemeralForms.cancel("eph_missing")).rejects.toMatchObject({ status: 404, code: "not_found" });
  });
});

describe("ephemeralForms.downloadFile", () => {
  const bytes = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x00, 0xff]);

  it("GETs the escaped file path and returns the unread binary Response", async () => {
    const { fetch, calls } = mockFetch(
      () =>
        new Response(bytes, {
          status: 200,
          headers: {
            "content-type": "application/pdf",
            "content-disposition": "attachment; filename=\"my receipt#1.pdf\"",
            "cache-control": "no-store",
          },
        })
    );
    const response = await client(fetch).ephemeralForms.downloadFile("eph_1", "0f1e-my receipt#1?.pdf");

    expect(calls[0]!.method).toBe("GET");
    expect(calls[0]!.url).toBe(`${API}/ephemeral-forms/eph_1/files/0f1e-my%20receipt%231%3F.pdf`);
    expect(calls[0]!.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(calls[0]!.headers.accept).toBe("*/*");
    expect(response).toBeInstanceOf(Response);
    expect(response.bodyUsed).toBe(false);
    expect(response.headers.get("content-type")).toBe("application/pdf");
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  it("downloads a file listed on a completed request", async () => {
    const { fetch, calls } = mockFetch(() => new Response(bytes));
    await client(fetch).ephemeralForms.downloadFile("eph_1", FILE.file_key);
    expect(new URL(calls[0]!.url).pathname).toBe(FILE.download_path);
  });

  it("throws 410 file_retention_expired as TryFormError without retrying", async () => {
    const { fetch, calls } = mockFetch(() =>
      json({ error: { code: "file_retention_expired", message: "The file retention period ended." } }, 410)
    );
    const error = (await client(fetch).ephemeralForms.downloadFile("eph_1", "k.pdf").catch((e: unknown) => e)) as TryFormError;
    expect(calls).toHaveLength(1);
    expect(error).toBeInstanceOf(TryFormError);
    expect(error).toMatchObject({ status: 410, code: "file_retention_expired", message: "The file retention period ended." });
  });

  it("throws 404 and retries 5xx like other GETs", async () => {
    const notFound = mockFetch(() => json({ error: { code: "not_found", message: "File not found." } }, 404));
    await expect(client(notFound.fetch).ephemeralForms.downloadFile("eph_1", "k")).rejects.toMatchObject({
      status: 404,
      code: "not_found",
    });

    const flaky = mockFetch(() => json({ error: { code: "internal_error", message: "x" } }, 502), () => new Response(bytes));
    const response = await client(flaky.fetch).ephemeralForms.downloadFile("eph_1", "k");
    expect(flaky.calls).toHaveLength(2);
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(bytes);
  });

  it("needs an API key and both path segments", async () => {
    const { fetch, calls } = mockFetch(() => new Response(bytes));
    const keyless = new TryForm({ apiKey: "", fetch });
    await expect(keyless.ephemeralForms.downloadFile("eph_1", "k")).rejects.toMatchObject({ code: "missing_api_key" });
    await expect(client(fetch).ephemeralForms.downloadFile("eph_1", "")).rejects.toBeInstanceOf(TypeError);
    expect(calls).toHaveLength(0);
  });
});
