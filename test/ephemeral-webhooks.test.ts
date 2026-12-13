import { createHmac } from "node:crypto";
import { describe, expect, expectTypeOf, it } from "vitest";
import {
  TryFormWebhookSignatureError,
  isEphemeralWebhookEvent,
  isTruncatedWebhookData,
  verifyWebhook,
  verifyWebhookRequest,
  type EphemeralCancelledWebhookData,
  type EphemeralCompletedWebhookData,
  type EphemeralExpiredWebhookData,
  type EphemeralFile,
  type EphemeralWebhookEvent,
  type SubmissionWebhookData,
  type TruncatedWebhookData,
  type TryFormWebhookEvent,
} from "../src/webhooks";
import type { EphemeralCompletedEvent as RootCompletedEvent } from "../src/index";

const NOW = 1_797_000_000;
const SECRET = "whsec_ZXBoZW1lcmFsX2NhbGxiYWNrX3NlY3JldA";

/**
 * Signs like TryForm's `sendSignedWebhook` (packages/core/src/webhooks/capture.ts), computed
 * independently with node:crypto: HMAC-SHA256 keyed with the UTF-8 text after `whsec_`, over
 * `{webhook-id}.{webhook-timestamp}.{body}`, base64, prefixed `v1,`.
 */
function sign(secret: string, msgId: string, timestamp: number, body: string): string {
  const key = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  return `v1,${createHmac("sha256", Buffer.from(key, "utf8")).update(`${msgId}.${timestamp}.${body}`).digest("base64")}`;
}

function headersFor(msgId: string, body: string, secret = SECRET, timestamp = NOW) {
  return {
    "webhook-id": msgId,
    "webhook-timestamp": String(timestamp),
    "webhook-signature": sign(secret, msgId, timestamp, body),
  };
}

const FILE: EphemeralFile = {
  field: "receipt",
  key: "ephemeral/ws_1/eph_1/0f1e2d3c4b5a69788796a5b4c3d2e1f0-receipt.pdf",
  file_key: "0f1e2d3c4b5a69788796a5b4c3d2e1f0-receipt.pdf",
  filename: "receipt.pdf",
  content_type: "application/pdf",
  size: 2048,
  download_path: "/v1/ephemeral-forms/eph_1/files/0f1e2d3c4b5a69788796a5b4c3d2e1f0-receipt.pdf",
};

const base = {
  ephemeral_form_id: "eph_1",
  title: "Approve invoice #4821",
  requester_name: "Billing Agent",
  context: { invoice_id: "inv_4821", run: 7 },
  expires_at: "2026-12-15T10:00:00.000Z",
  submitted_at: null,
  expired_at: null,
  cancelled_at: null,
};

const envelopes = {
  completed: {
    id: "dlv_completed",
    type: "ephemeral.completed",
    timestamp: "2026-12-14T11:00:00.000Z",
    api_version: "2026-10-30",
    data: {
      ...base,
      status: "completed",
      submitted_at: "2026-12-14T11:00:00.000Z",
      fields: { decision: "approve", amount: 1200, urgent: true, note: "تمت الموافقة ✓" },
      files: [FILE],
    },
  },
  expired: {
    id: "dlv_expired",
    type: "ephemeral.expired",
    timestamp: "2026-12-15T10:05:00.000Z",
    api_version: "2026-10-30",
    data: { ...base, status: "expired", expired_at: "2026-12-15T10:00:00.000Z" },
  },
  cancelled: {
    id: "dlv_cancelled",
    type: "ephemeral.cancelled",
    timestamp: "2026-12-14T12:00:00.000Z",
    api_version: "2026-10-30",
    data: { ...base, context: null, status: "cancelled", cancelled_at: "2026-12-14T12:00:00.000Z" },
  },
} as const;

describe("ephemeral.* webhooks: signature verification", () => {
  it.each(Object.entries(envelopes))("verifies a signed ephemeral.%s callback", async (_, envelope) => {
    const rawBody = JSON.stringify(envelope);
    const event = await verifyWebhook({
      rawBody,
      headers: headersFor(envelope.id, rawBody),
      secret: SECRET,
      nowSeconds: NOW,
    });
    expect(event).toEqual(envelope);
    expect(isEphemeralWebhookEvent(event)).toBe(true);
  });

  it("verifies a Fetch Request signed with a caller-supplied callback_secret (no whsec_ prefix)", async () => {
    const secret = "my-own-callback-secret-1234";
    const rawBody = JSON.stringify(envelopes.completed);
    const request = new Request("https://example.com/hooks/tryform", {
      method: "POST",
      headers: { "content-type": "application/json", ...headersFor("dlv_completed", rawBody, secret) },
      body: rawBody,
    });
    const event = await verifyWebhookRequest(request, { secret, nowSeconds: NOW });
    expect(event.type).toBe("ephemeral.completed");
  });

  it("rejects a tampered body, a wrong secret and a stale timestamp", async () => {
    const rawBody = JSON.stringify(envelopes.cancelled);
    const headers = headersFor("dlv_cancelled", rawBody);

    const tampered = rawBody.replace('"cancelled"', '"completed"');
    await expect(verifyWebhook({ rawBody: tampered, headers, secret: SECRET, nowSeconds: NOW })).rejects.toMatchObject({
      reason: "invalid_signature",
    });
    await expect(verifyWebhook({ rawBody, headers, secret: "whsec_other", nowSeconds: NOW })).rejects.toBeInstanceOf(
      TryFormWebhookSignatureError
    );
    await expect(verifyWebhook({ rawBody, headers, secret: SECRET, nowSeconds: NOW + 301 })).rejects.toMatchObject({
      reason: "timestamp_out_of_tolerance",
    });
  });

  it("verifies a truncated ephemeral.completed envelope", async () => {
    const envelope = { ...envelopes.completed, data: { _tryform_truncated: true, original_size_bytes: 600_000 } };
    const rawBody = JSON.stringify(envelope);
    const event = await verifyWebhook({ rawBody, headers: headersFor(envelope.id, rawBody), secret: SECRET, nowSeconds: NOW });
    expect(event.type === "ephemeral.completed" && isTruncatedWebhookData(event.data)).toBe(true);
  });
});

describe("ephemeral.* webhooks: type narrowing", () => {
  /** What a handler looks like; returns a summary so the test can assert the runtime path. */
  function handle(event: TryFormWebhookEvent): string {
    switch (event.type) {
      case "ephemeral.completed": {
        if (isTruncatedWebhookData(event.data)) {
          expectTypeOf(event.data).toEqualTypeOf<TruncatedWebhookData>();
          return `truncated ${event.data.original_size_bytes}`;
        }
        expectTypeOf(event.data).toEqualTypeOf<EphemeralCompletedWebhookData>();
        expectTypeOf(event.data.status).toEqualTypeOf<"completed">();
        expectTypeOf(event.data.submitted_at).toEqualTypeOf<string>();
        expectTypeOf(event.data.fields).toEqualTypeOf<Record<string, unknown>>();
        expectTypeOf(event.data.context).toEqualTypeOf<Record<string, unknown> | null>();
        const file = event.data.files[0];
        if (file) {
          expectTypeOf(file.filename).toEqualTypeOf<string>();
          // @ts-expect-error ephemeral files carry `filename`, never `name`.
          void file.name;
        }
        return `completed ${event.data.ephemeral_form_id} ${String(event.data.fields.decision)} ${file?.filename}`;
      }
      case "ephemeral.expired":
        expectTypeOf(event.data).toEqualTypeOf<EphemeralExpiredWebhookData>();
        expectTypeOf(event.data.expired_at).toEqualTypeOf<string>();
        // @ts-expect-error only ephemeral.completed carries answers.
        void event.data.fields;
        return `expired ${event.data.expired_at}`;
      case "ephemeral.cancelled":
        expectTypeOf(event.data).toEqualTypeOf<EphemeralCancelledWebhookData>();
        expectTypeOf(event.data.cancelled_at).toEqualTypeOf<string>();
        return `cancelled ${event.data.cancelled_at}`;
      case "submission.created":
      case "submission.spam":
        // Existing submission events are unchanged.
        if (!isTruncatedWebhookData(event.data)) expectTypeOf(event.data).toEqualTypeOf<SubmissionWebhookData>();
        return event.type;
      case "endpoint.test":
        return event.data.message;
      default: {
        const exhaustive: never = event;
        return exhaustive;
      }
    }
  }

  it("narrows each verified event on event.type", async () => {
    const summaries: string[] = [];
    for (const envelope of Object.values(envelopes)) {
      const rawBody = JSON.stringify(envelope);
      const event = await verifyWebhook({ rawBody, headers: headersFor(envelope.id, rawBody), secret: SECRET, nowSeconds: NOW });
      summaries.push(handle(event));
    }
    expect(summaries).toEqual([
      "completed eph_1 approve receipt.pdf",
      "expired 2026-12-15T10:00:00.000Z",
      "cancelled 2026-12-14T12:00:00.000Z",
    ]);
  });

  it("isEphemeralWebhookEvent narrows to the ephemeral union and rejects submission events", () => {
    const submission = { id: "dlv_s", type: "submission.created", timestamp: "t", api_version: "2026-10-30", data: {} };
    expect(isEphemeralWebhookEvent(submission as TryFormWebhookEvent)).toBe(false);

    const event = envelopes.expired as unknown as TryFormWebhookEvent;
    if (isEphemeralWebhookEvent(event)) {
      expectTypeOf(event).toEqualTypeOf<EphemeralWebhookEvent>();
    } else {
      throw new Error("expected an ephemeral event");
    }
  });

  it("re-exports the event types from the package root", () => {
    expectTypeOf<RootCompletedEvent["type"]>().toEqualTypeOf<"ephemeral.completed">();
  });
});
