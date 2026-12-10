import { createHmac } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import {
  TryFormWebhookSignatureError,
  isFileReference,
  isTruncatedWebhookData,
  signWebhookPayload,
  verifyWebhook,
  verifyWebhookRequest,
  type TryFormWebhookEvent,
} from "../src/webhooks";
import { TryFormWebhookSignatureError as RootSignatureError } from "../src/index";

/**
 * Golden vector produced by running TryForm's own signer,
 * `packages/core/src/webhooks/signature.ts` (`signWebhookPayload`, used by
 * `packages/core/src/webhooks/capture.ts#sendSignedWebhook`), on these exact inputs.
 * The secret is valid base64 on purpose: a verifier that base64-decodes the key gets a
 * different HMAC and must reject this signature.
 */
const GOLDEN = {
  msgId: "dlv_7c1e9a4b2d3f4e5a6b7c8d9e0f",
  timestamp: 1773480600,
  secret: "whsec_dGVzdF9zZWNyZXRfZm9yX3RyeWZvcm1fZ29sZGVu",
  signature: "v1,mnbTfKXKiBwkvFW55L2fCoXizYm6HyPyoc30APTya7E=",
  payload:
    '{"id":"dlv_7c1e9a4b2d3f4e5a6b7c8d9e0f","type":"submission.created","timestamp":"2026-03-14T09:30:00.000Z","api_version":"2026-10-30","data":{"submission_id":"sub_3f9a0c2e7b4d4e1a9c8b6d5f2e","form":{"id":"frm_8f2c1a9b0d3e4f56","name":"Contact"},"fields":{"name":"Ada Lovelace","email":"ada@example.com","note":"héllo ✓","resume":{"_type":"file","key":"uploads/frm_8f2c1a9b0d3e4f56/2026-03-14/a1b2c3d4e5f60718-cv.pdf","name":"cv.pdf","size":204800,"type":"application/pdf"}},"meta":{"origin":"https://example.com","referrer":"https://example.com/contact","user_agent":"Mozilla/5.0","country":"GB","subject":null,"reply_to":null,"utm":{"utm_source":"newsletter","utm_campaign":"launch"}},"spam":{"score":0,"reasons":[]},"is_test":false,"created_at":"2026-03-14T09:30:00.000Z","submission_url":"https://app.tryform.io/w/acme/forms/frm_8f2c1a9b0d3e4f56/submissions/sub_3f9a0c2e7b4d4e1a9c8b6d5f2e"}}',
};

const goldenHeaders = () => ({
  "webhook-id": GOLDEN.msgId,
  "webhook-timestamp": String(GOLDEN.timestamp),
  "webhook-signature": GOLDEN.signature,
});

async function expectReason(promise: Promise<unknown>, reason: TryFormWebhookSignatureError["reason"]) {
  const error = await promise.then(
    () => {
      throw new Error("expected verification to fail");
    },
    (e: unknown) => e
  );
  expect(error).toBeInstanceOf(TryFormWebhookSignatureError);
  expect((error as TryFormWebhookSignatureError).reason).toBe(reason);
}

describe("signing parity with TryForm", () => {
  it("verifies the golden vector signed by TryForm's signer", async () => {
    const event = await verifyWebhook({
      rawBody: GOLDEN.payload,
      headers: goldenHeaders(),
      secret: GOLDEN.secret,
      nowSeconds: GOLDEN.timestamp,
    });
    expect(event.type).toBe("submission.created");
    if (event.type !== "submission.created" || isTruncatedWebhookData(event.data)) throw new Error("narrowing");
    expect(event.data.meta.utm).toEqual({ utm_source: "newsletter", utm_campaign: "launch" });
    expect(isFileReference(event.data.fields.resume)).toBe(true);
    expect(event.data.fields.note).toBe("héllo ✓");
  });

  it("produces the same signature as TryForm's signer", async () => {
    await expect(
      signWebhookPayload({
        secret: GOLDEN.secret,
        msgId: GOLDEN.msgId,
        timestamp: GOLDEN.timestamp,
        rawBody: GOLDEN.payload,
      })
    ).resolves.toBe(GOLDEN.signature);
  });

  it("keys the HMAC with the UTF-8 text after whsec_, not base64-decoded bytes", () => {
    const content = `${GOLDEN.msgId}.${GOLDEN.timestamp}.${GOLDEN.payload}`;
    const keyText = GOLDEN.secret.slice("whsec_".length);
    const utf8 = createHmac("sha256", Buffer.from(keyText, "utf8")).update(content).digest("base64");
    const base64Decoded = createHmac("sha256", Buffer.from(keyText, "base64")).update(content).digest("base64");
    expect(`v1,${utf8}`).toBe(GOLDEN.signature);
    expect(`v1,${base64Decoded}`).not.toBe(GOLDEN.signature);
  });

  it("rejects a signature made with the base64-decoded key (generic Standard Webhooks libraries)", async () => {
    const keyText = GOLDEN.secret.slice("whsec_".length);
    const wrong = createHmac("sha256", Buffer.from(keyText, "base64"))
      .update(`${GOLDEN.msgId}.${GOLDEN.timestamp}.${GOLDEN.payload}`)
      .digest("base64");
    await expectReason(
      verifyWebhook({
        rawBody: GOLDEN.payload,
        headers: { ...goldenHeaders(), "webhook-signature": `v1,${wrong}` },
        secret: GOLDEN.secret,
        nowSeconds: GOLDEN.timestamp,
      }),
      "invalid_signature"
    );
  });
});

describe("verifyWebhook", () => {
  const now = 1_800_000_000;
  const body = JSON.stringify({
    id: "dlv_1",
    type: "endpoint.test",
    timestamp: "2027-01-15T08:00:00.000Z",
    api_version: "2026-10-30",
    data: { test: true, message: "This is a test webhook payload from TryForm.", timestamp: "2027-01-15T08:00:00.000Z" },
  });

  async function signed(secret = "whsec_c2VjcmV0", ts = now, rawBody = body) {
    return signWebhookPayload({ secret, msgId: "dlv_1", timestamp: ts, rawBody });
  }

  it("accepts a raw secret without the whsec_ prefix", async () => {
    const signature = await signWebhookPayload({ secret: "plain-secret", msgId: "dlv_1", timestamp: now, rawBody: body });
    const event = await verifyWebhook({
      rawBody: body,
      headers: { "webhook-id": "dlv_1", "webhook-timestamp": String(now), "webhook-signature": signature },
      secret: "plain-secret",
      nowSeconds: now,
    });
    expect(event.type).toBe("endpoint.test");
  });

  it("treats whsec_X and X as the same key", async () => {
    const signature = await signed("whsec_shared");
    await expect(
      verifyWebhook({
        rawBody: body,
        headers: { "webhook-id": "dlv_1", "webhook-timestamp": String(now), "webhook-signature": signature },
        secret: "shared",
        nowSeconds: now,
      })
    ).resolves.toMatchObject({ type: "endpoint.test" });
  });

  it("accepts any matching entry among several space-separated signatures", async () => {
    const good = await signed();
    const event = await verifyWebhook({
      rawBody: body,
      headers: {
        "webhook-id": "dlv_1",
        "webhook-timestamp": String(now),
        "webhook-signature": `v1,bad v1a,${good.slice(3)} ${good}`,
      },
      secret: "whsec_c2VjcmV0",
      nowSeconds: now,
    });
    expect(event.id).toBe("dlv_1");
  });

  it("reads a Headers instance", async () => {
    const headers = new Headers({
      "Webhook-Id": "dlv_1",
      "Webhook-Timestamp": String(now),
      "Webhook-Signature": await signed(),
    });
    await expect(verifyWebhook({ rawBody: body, headers, secret: "whsec_c2VjcmV0", nowSeconds: now })).resolves.toMatchObject({
      type: "endpoint.test",
    });
  });

  it("reads Node/Express header objects case-insensitively, including array values", async () => {
    const signature = await signed();
    await expect(
      verifyWebhook({
        rawBody: body,
        headers: { "Webhook-ID": "dlv_1", "WEBHOOK-TIMESTAMP": String(now), "webhook-Signature": ["v1,nope", signature] },
        secret: "whsec_c2VjcmV0",
        nowSeconds: now,
      })
    ).resolves.toMatchObject({ type: "endpoint.test" });
  });

  it("decodes a Uint8Array (Buffer) body as UTF-8", async () => {
    const event = await verifyWebhook({
      rawBody: Buffer.from(GOLDEN.payload, "utf8"),
      headers: goldenHeaders(),
      secret: GOLDEN.secret,
      nowSeconds: GOLDEN.timestamp,
    });
    expect(event.type).toBe("submission.created");
    await expect(
      verifyWebhook({
        rawBody: new TextEncoder().encode(GOLDEN.payload),
        headers: goldenHeaders(),
        secret: GOLDEN.secret,
        nowSeconds: GOLDEN.timestamp,
      })
    ).resolves.toMatchObject({ id: GOLDEN.msgId });
  });

  it("accepts timestamps exactly at the tolerance edge", async () => {
    const ts = now - 300;
    await expect(
      verifyWebhook({
        rawBody: body,
        headers: { "webhook-id": "dlv_1", "webhook-timestamp": String(ts), "webhook-signature": await signed(undefined, ts) },
        secret: "whsec_c2VjcmV0",
        nowSeconds: now,
      })
    ).resolves.toBeDefined();
  });

  describe("rejections", () => {
    const base = async () => ({
      rawBody: body,
      headers: { "webhook-id": "dlv_1", "webhook-timestamp": String(now), "webhook-signature": await signed() } as Record<
        string,
        string | undefined
      >,
      secret: "whsec_c2VjcmV0",
      nowSeconds: now,
    });

    it.each(["webhook-id", "webhook-timestamp", "webhook-signature"])("missing %s", async (name) => {
      const input = await base();
      delete input.headers[name];
      await expectReason(verifyWebhook(input), "missing_headers");
    });

    it("non-numeric timestamp", async () => {
      const input = await base();
      input.headers["webhook-timestamp"] = "2027-01-15T08:00:00Z";
      await expectReason(verifyWebhook(input), "invalid_timestamp");
    });

    it("expired timestamp", async () => {
      const ts = now - 301;
      const input = await base();
      input.headers["webhook-timestamp"] = String(ts);
      input.headers["webhook-signature"] = await signed(undefined, ts);
      await expectReason(verifyWebhook(input), "timestamp_out_of_tolerance");
    });

    it("future timestamp beyond tolerance", async () => {
      const ts = now + 301;
      const input = await base();
      input.headers["webhook-timestamp"] = String(ts);
      input.headers["webhook-signature"] = await signed(undefined, ts);
      await expectReason(verifyWebhook(input), "timestamp_out_of_tolerance");
    });

    it("honours a custom toleranceSeconds", async () => {
      const ts = now - 30;
      const input = await base();
      input.headers["webhook-timestamp"] = String(ts);
      input.headers["webhook-signature"] = await signed(undefined, ts);
      await expectReason(verifyWebhook({ ...input, toleranceSeconds: 10 }), "timestamp_out_of_tolerance");
    });

    it("modified body", async () => {
      const input = await base();
      await expectReason(verifyWebhook({ ...input, rawBody: body.replace("TryForm", "Tryform") }), "invalid_signature");
    });

    it("re-serialised JSON", async () => {
      const input = await base();
      await expectReason(verifyWebhook({ ...input, rawBody: JSON.stringify(JSON.parse(body), null, 2) }), "invalid_signature");
    });

    it("wrong secret", async () => {
      const input = await base();
      await expectReason(verifyWebhook({ ...input, secret: "whsec_other" }), "invalid_signature");
    });

    it("unsupported signature version", async () => {
      const input = await base();
      input.headers["webhook-signature"] = input.headers["webhook-signature"]!.replace("v1,", "v2,");
      await expectReason(verifyWebhook(input), "invalid_signature");
    });

    it("validly signed body that isn't JSON", async () => {
      const rawBody = "not json";
      const signature = await signed(undefined, now, rawBody);
      const input = await base();
      input.headers["webhook-signature"] = signature;
      await expectReason(verifyWebhook({ ...input, rawBody }), "invalid_json");
    });

    it("throws a TypeError for a parsed body or an empty secret", async () => {
      const input = await base();
      await expect(verifyWebhook({ ...input, rawBody: JSON.parse(body) })).rejects.toBeInstanceOf(TypeError);
      await expect(verifyWebhook({ ...input, secret: "whsec_" })).rejects.toBeInstanceOf(TypeError);
      await expect(verifyWebhook({ ...input, secret: "" })).rejects.toBeInstanceOf(TypeError);
    });
  });

  it("errors are the same class from tryform and tryform/webhooks", () => {
    expect(RootSignatureError).toBe(TryFormWebhookSignatureError);
  });
});

describe("runtime without a global crypto (Node.js 18)", () => {
  it("falls back to node:crypto's webcrypto", async () => {
    vi.stubGlobal("crypto", undefined);
    try {
      expect((globalThis as { crypto?: unknown }).crypto).toBeUndefined();
      const event = await verifyWebhook({
        rawBody: GOLDEN.payload,
        headers: goldenHeaders(),
        secret: GOLDEN.secret,
        nowSeconds: GOLDEN.timestamp,
      });
      expect(event.id).toBe(GOLDEN.msgId);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("verifyWebhookRequest", () => {
  it("verifies a Fetch API Request", async () => {
    const request = new Request("https://example.com/webhooks/tryform", {
      method: "POST",
      headers: { "content-type": "application/json", ...goldenHeaders() },
      body: GOLDEN.payload,
    });
    const event: TryFormWebhookEvent = await verifyWebhookRequest(request, {
      secret: GOLDEN.secret,
      nowSeconds: GOLDEN.timestamp,
    });
    expect(event.id).toBe(GOLDEN.msgId);
  });

  it("rejects a tampered Request", async () => {
    const request = new Request("https://example.com/webhooks/tryform", {
      method: "POST",
      headers: goldenHeaders(),
      body: GOLDEN.payload.replace("Ada", "Eve"),
    });
    await expectReason(verifyWebhookRequest(request, { secret: GOLDEN.secret, nowSeconds: GOLDEN.timestamp }), "invalid_signature");
  });

  it("uses the real clock when nowSeconds is omitted", async () => {
    const ts = Math.floor(Date.now() / 1000);
    const rawBody = '{"id":"dlv_2","type":"endpoint.test","timestamp":"x","api_version":"2026-10-30","data":{"message":"hi","timestamp":"x"}}';
    const signature = await signWebhookPayload({ secret: "whsec_k", msgId: "dlv_2", timestamp: ts, rawBody });
    const request = new Request("https://example.com/hook", {
      method: "POST",
      headers: { "webhook-id": "dlv_2", "webhook-timestamp": String(ts), "webhook-signature": signature },
      body: rawBody,
    });
    await expect(verifyWebhookRequest(request, { secret: "whsec_k" })).resolves.toMatchObject({ id: "dlv_2" });
  });
});
