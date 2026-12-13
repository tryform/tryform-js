/**
 * Zero-dependency verification of TryForm webhooks (Standard Webhooks headers, HMAC-SHA256)
 * using Web Crypto. Runs in Node.js 18+, Cloudflare Workers, Deno, Bun and edge runtimes.
 */
import { TryFormWebhookSignatureError } from "./errors";
import type { TryFormWebhookEvent } from "./webhook-types";

export { TryFormWebhookSignatureError } from "./errors";
export type { TryFormWebhookSignatureErrorReason } from "./errors";
export * from "./webhook-types";

/** Default allowed clock skew between TryForm and your server, in seconds. */
export const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

/** Header value shapes from `Headers`, Node's `IncomingHttpHeaders`, Express, Hono, etc. */
export type WebhookHeaders =
  | Headers
  | Record<string, string | string[] | undefined | null>;

export interface VerifyWebhookOptions {
  /**
   * The signing secret shown once when the endpoint was created (`whsec_…`). For `ephemeral.*`
   * callbacks, the ephemeral form's `callback_secret`: the one you passed to
   * `ephemeralForms.create`, or the generated `whsec_…` value it returned.
   *
   * **Key derivation:** TryForm signs with the UTF-8 bytes of the secret text after the
   * `whsec_` prefix. The secret is **not** base64-decoded, unlike generic Standard Webhooks
   * libraries, whose verifiers therefore reject TryForm signatures. A secret without the
   * prefix is used as-is.
   */
  secret: string;
  /** Maximum allowed distance between `webhook-timestamp` and now, in seconds. Default 300. */
  toleranceSeconds?: number;
  /** Override the current Unix time in seconds (for deterministic tests). */
  nowSeconds?: number;
}

export interface VerifyWebhookInput extends VerifyWebhookOptions {
  /**
   * The request body exactly as received, before any JSON parsing. Re-serialised JSON won't
   * match the signature. A `Uint8Array` / `Buffer` is decoded as UTF-8.
   */
  rawBody: string | Uint8Array | ArrayBuffer;
  /** Request headers. Lookup is case-insensitive. */
  headers: WebhookHeaders;
}

const SECRET_PREFIX = "whsec_";
const encoder = new TextEncoder();

/**
 * Verifies a TryForm webhook and returns the parsed event.
 *
 * Checks, in order: the `webhook-id`, `webhook-timestamp` and `webhook-signature` headers are
 * present; the timestamp is a Unix time within `toleranceSeconds`; one `v1,` entry of
 * `webhook-signature` (space-separated) equals the base64 HMAC-SHA256 of
 * `{webhook-id}.{webhook-timestamp}.{rawBody}` (compared in constant time); the body is JSON.
 *
 * The HMAC key is the UTF-8 text of `secret` after stripping a leading `whsec_`; it is **not**
 * base64-decoded.
 *
 * @throws {TryFormWebhookSignatureError} with `reason` set to the failed check.
 */
export async function verifyWebhook(input: VerifyWebhookInput): Promise<TryFormWebhookEvent> {
  const { headers, secret } = input;
  const rawBody = decodeBody(input.rawBody);
  const keyText = normaliseSecret(secret);

  const msgId = readHeader(headers, "webhook-id");
  const timestampHeader = readHeader(headers, "webhook-timestamp");
  const signatureHeader = readHeader(headers, "webhook-signature", " ");
  if (!msgId || !timestampHeader || !signatureHeader) {
    throw new TryFormWebhookSignatureError("missing_headers");
  }

  const trimmedTimestamp = timestampHeader.trim();
  if (!/^\d{1,15}$/.test(trimmedTimestamp)) {
    throw new TryFormWebhookSignatureError("invalid_timestamp");
  }
  const timestamp = Number(trimmedTimestamp);
  if (!Number.isFinite(timestamp)) {
    throw new TryFormWebhookSignatureError("invalid_timestamp");
  }

  const tolerance = input.toleranceSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  if (!Number.isFinite(tolerance) || tolerance < 0) {
    throw new TypeError("toleranceSeconds must be a non-negative number");
  }
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - timestamp) > tolerance) {
    throw new TryFormWebhookSignatureError("timestamp_out_of_tolerance");
  }

  const expected = await computeSignature(keyText, `${msgId}.${trimmedTimestamp}.${rawBody}`);

  let matched = false;
  for (const entry of signatureHeader.split(/\s+/)) {
    if (!entry) continue;
    const comma = entry.indexOf(",");
    if (comma === -1) continue;
    const version = entry.slice(0, comma);
    // A repeated header joined by `Headers` reads "v1,a, v1,b": drop the joining comma.
    const signature = entry.slice(comma + 1).replace(/,+$/, "");
    // Check every entry (no early exit) so timing doesn't reveal which one matched.
    if (version === "v1" && constantTimeEqual(signature, expected)) matched = true;
  }
  if (!matched) {
    throw new TryFormWebhookSignatureError("invalid_signature");
  }

  try {
    return JSON.parse(rawBody) as TryFormWebhookEvent;
  } catch (cause) {
    throw new TryFormWebhookSignatureError("invalid_json", undefined, { cause });
  }
}

/**
 * Reads the raw body of a Fetch API `Request` (Next.js App Router, Cloudflare Workers, Hono,
 * Deno, Bun) and verifies it with {@link verifyWebhook}. Consumes the request body.
 */
export async function verifyWebhookRequest(
  request: Request,
  options: VerifyWebhookOptions
): Promise<TryFormWebhookEvent> {
  const rawBody = await request.text();
  return verifyWebhook({ ...options, rawBody, headers: request.headers });
}

/**
 * Computes the `webhook-signature` value TryForm would send (`v1,<base64>`). Useful for
 * signing fixtures in your own tests.
 */
export async function signWebhookPayload(input: {
  secret: string;
  msgId: string;
  timestamp: number | string;
  rawBody: string;
}): Promise<string> {
  const signature = await computeSignature(
    normaliseSecret(input.secret),
    `${input.msgId}.${input.timestamp}.${input.rawBody}`
  );
  return `v1,${signature}`;
}

function normaliseSecret(secret: unknown): string {
  if (typeof secret !== "string" || secret.length === 0) {
    throw new TypeError("A webhook signing secret is required");
  }
  const keyText = secret.startsWith(SECRET_PREFIX) ? secret.slice(SECRET_PREFIX.length) : secret;
  if (keyText.length === 0) {
    throw new TypeError("The webhook signing secret is empty after the whsec_ prefix");
  }
  return keyText;
}

function decodeBody(rawBody: unknown): string {
  if (typeof rawBody === "string") return rawBody;
  if (rawBody instanceof Uint8Array) return new TextDecoder().decode(rawBody);
  if (rawBody instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(rawBody));
  throw new TypeError(
    "rawBody must be the raw request body (string, Uint8Array or ArrayBuffer), not parsed JSON"
  );
}

function readHeader(headers: WebhookHeaders, name: string, joiner = ","): string | undefined {
  if (typeof (headers as Headers)?.get === "function") {
    return (headers as Headers).get(name) ?? undefined;
  }
  if (!headers || typeof headers !== "object") return undefined;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) continue;
    if (value === undefined || value === null) return undefined;
    return Array.isArray(value) ? value.join(joiner) : String(value);
  }
  return undefined;
}

type SubtleLike = Pick<SubtleCrypto, "importKey" | "sign">;
let subtlePromise: Promise<SubtleLike> | undefined;

function getSubtle(): Promise<SubtleLike> {
  const globalSubtle = (globalThis as { crypto?: Crypto }).crypto?.subtle;
  if (globalSubtle) return Promise.resolve(globalSubtle);
  // Node.js 18 has no global `crypto`; load Web Crypto from `node:crypto` only when needed.
  // The specifier is a variable so bundlers for browser/edge targets don't try to resolve it.
  subtlePromise ??= (async () => {
    const specifier = "node:crypto";
    const mod = (await import(/* webpackIgnore: true */ /* @vite-ignore */ specifier)) as {
      webcrypto?: { subtle?: SubtleLike };
    };
    if (!mod.webcrypto?.subtle) {
      throw new Error("Web Crypto (crypto.subtle) is not available in this runtime");
    }
    return mod.webcrypto.subtle;
  })();
  return subtlePromise;
}

async function computeSignature(keyText: string, content: string): Promise<string> {
  const subtle = await getSubtle();
  const key = await subtle.importKey(
    "raw",
    encoder.encode(keyText),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const mac = await subtle.sign("HMAC", key, encoder.encode(content));
  return bytesToBase64(new Uint8Array(mac));
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]!);
  return btoa(binary);
}

/** Compares two strings in time that depends only on their lengths. */
function constantTimeEqual(a: string, b: string): boolean {
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let i = 0; i < length; i++) {
    diff |= (a.charCodeAt(i) || 0) ^ (b.charCodeAt(i) || 0);
  }
  return diff === 0;
}
