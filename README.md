# tryform

The official TypeScript SDK for [TryForm](https://tryform.io): submit to forms, upload files straight to
storage, send one-time ephemeral forms from AI agents and workflows, verify webhook signatures, manage forms
over the REST API, and generate form schemas from Zod.

- **Zero runtime dependencies.** Standard `fetch`, `AbortController` and Web Crypto only.
- **Runs everywhere:** Node.js 18+, Cloudflare Workers, Deno, Bun, Next.js (App Router and Edge).
- **ESM and CommonJS**, with types for both.

```sh
npm install tryform
```

Full documentation lives at [docs.tryform.io](https://docs.tryform.io).

## Entry points

| Import | What's in it |
| --- | --- |
| `tryform` | `TryForm` client, all request/response types, error classes |
| `tryform/webhooks` | `verifyWebhook`, `verifyWebhookRequest`, webhook event types |
| `tryform/zod` | `zodToTryFormSchema`, `tfField` helpers (needs `zod` 3.23+ or 4) |
| `tryform/errors` | `TryFormError`, `TryFormValidationError`, `TryFormWebhookSignatureError`, `TryFormTimeoutError` |

## Quickstart: submit to a form

Public form endpoints need no API key, so this works in the browser too.

```ts
import { TryForm, TryFormValidationError } from "tryform";

const tf = new TryForm();

try {
  const { id } = await tf.submissions.submit(
    "frm_8f2c1a9b0d3e4f56",
    { name: "Ada Lovelace", email: "ada@example.com", message: "Hello!" },
    { utm: { utm_source: "newsletter", utm_campaign: "launch" } },
  );
  console.log("Stored submission", id);
} catch (error) {
  if (error instanceof TryFormValidationError) {
    // HTTP 422 from a form with strict validation: Field Key → message
    console.log(error.fieldErrors); // { email: "Please enter a valid email address." }
  } else {
    throw error;
  }
}
```

`submit` posts JSON to `https://tryform.io/f/:formId`. Options:

| Option | Sent as |
| --- | --- |
| `utm` | `utm_*` query parameters, stored in the submission's `meta.utm` |
| `subject`, `replyTo` | `_subject`, `_replyto` |
| `turnstileToken` | `cf-turnstile-response` |
| `renderTimestamp` | `_fz_ts` (the `ts` from `forms.getSchema`, for Shield spam checks) |
| `isTest` | `?test=true` |

Read a form's public schema (fields, steps, layout, conditional rules and settings) with
`tf.forms.getSchema(formId)`.

## File uploads

`uploadFile` asks TryForm for a presigned URL, `PUT`s the bytes directly to storage, and returns the file
reference to submit:

```ts
const resume = await tf.uploads.uploadFile(formId, fileInput.files[0]);
await tf.submissions.submit(formId, { name: "Ada", resume });
// resume = { _type: "file", key: "uploads/…", name: "cv.pdf", size: 204800, type: "application/pdf" }
```

It accepts a `File`, `Blob`, `ArrayBuffer` or typed array (pass `{ filename }` for raw bytes). Use
`tf.uploads.presign(formId, { filename, size, type })` for the presign step alone.

## REST API

Server-side calls to `https://api.tryform.io/v1` need a workspace API key
([Settings → API keys](https://docs.tryform.io/developers/api-keys)). Keep it on the server.

```ts
const tf = new TryForm(process.env.TRYFORM_API_KEY); // or new TryForm() with TRYFORM_API_KEY set

const forms = await tf.forms.list({ limit: 25 });
const page = await tf.submissions.list("frm_…", { status: "received", limit: 50 });
const next = page.has_more ? await tf.submissions.list("frm_…", { cursor: page.next_cursor! }) : null;

const endpoint = await tf.webhooks.create({ form_id: "frm_…", url: "https://example.com/webhooks/tryform" });
console.log(endpoint.secret); // whsec_… shown only once

const failed = await tf.webhooks.listDeliveries(endpoint.id, { status: "failed" });
for (const delivery of failed.data) await tf.webhooks.replayDelivery(endpoint.id, delivery.id);
```

| Namespace | Methods |
| --- | --- |
| `tf.forms` | `list`, `get`, `create`, `update`, `delete`, `stats`, `sync`, `getSchema` |
| `tf.submissions` | `list`, `get`, `delete`, `submit` |
| `tf.uploads` | `presign`, `uploadFile` |
| `tf.webhooks` | `list`, `get`, `create`, `update`, `delete`, `listDeliveries`, `replayDelivery` |
| `tf.ephemeralForms` | `create`, `get`, `list`, `cancel`, `downloadFile` ([below](#ephemeral-forms)) |
| `tf.workspace` | `get` |

### Configuration

```ts
new TryForm({
  apiKey: "tf_live_…",
  apiUrl: "https://api.tryform.io/v1", // default
  formUrl: "https://tryform.io",       // default
  timeoutMs: 10_000,                   // per attempt
  maxRetries: 2,                       // GET only
  fetch: env.TRYFORM.fetch,            // e.g. a Cloudflare Service Binding
  headers: {},                         // extra headers (server-side; browsers' CORS rules limit them)
});
```

`GET` requests are retried after network errors, timeouts, `429` and `5xx`, with exponential backoff and
jitter (honouring `Retry-After`). `POST`, `PATCH` and `DELETE` are never retried, so a submission is never
sent twice. Every method also takes `{ signal, timeoutMs, headers }` as its last argument.

### Errors

| Class | When |
| --- | --- |
| `TryFormError` | Any non-2xx response: `status`, `code` (e.g. `insufficient_scope`), `message`, `requestId`, `details`. `status` is `0` for network errors and `missing_api_key` |
| `TryFormValidationError` | `422 validation_failed` with `fieldErrors` (extends `TryFormError`) |
| `TryFormTimeoutError` | The request exceeded `timeoutMs` |
| `TryFormWebhookSignatureError` | Webhook verification failed; `reason` says which check |

## Ephemeral forms

An ephemeral form is a one-time link for a single respondent: an AI agent or workflow asks a person for
structured input (an approval, a missing detail, a document), gets typed answers back, and the link dies on
completion, cancellation or expiry. Answers come back as typed JSON, plus a signed `ephemeral.*` webhook to
your `callback_url`. See the [ephemeral forms guide](https://docs.tryform.io/developers/ephemeral-forms).

> **Least privilege for agents:** give an AI agent its own API key with only the `ephemeral:write` (create,
> cancel) and `ephemeral:read` (get, list, download files) scopes, not a full workspace key. Keys with
> `forms:write` / `forms:read` are also accepted for backwards compatibility.

```ts
import { TryForm, TryFormError } from "tryform";

const tf = new TryForm(process.env.TRYFORM_AGENT_KEY); // scopes: ephemeral:read, ephemeral:write

const request = await tf.ephemeralForms.create(
  {
    title: "Approve invoice #4821",
    requester_name: "Billing Agent",
    locale: "en", // "en" | "ar" (Arabic, right-to-left) for the page chrome
    fields: [
      { name: "decision", type: "radio", options: ["approve|Approve", "reject|Reject"], required: true },
      { name: "amount", type: "number", label: "Approved amount" },
      { name: "receipt", type: "file", label: "Signed receipt" },
    ],
    prefill: { amount: 1249.5 },
    context: { invoice_id: "inv_4821" }, // returned with the result, never shown to the respondent
    expires_in_seconds: 86_400,
    callback_url: "https://example.com/hooks/tryform",
  },
  { idempotencyKey: "invoice-4821-approval" }, // sent as Idempotency-Key
);

sendToApprover(request.url); // the one-time link, only returned by create
const secret = request.callback_secret; // generated whsec_… for callback_url, returned once
```

Describe the form with exactly one of `fields` (one step), `steps` (`[{ title, fields }]`) or `schema` (a
full `FormSchemaV2`, e.g. from `zodToTryFormSchema`). Set the lifetime with `expires_in_seconds` or
`expires_at` and keep uploads for `file_retention_days`. Retrying `create` with the same `idempotencyKey`
returns the original request (`replayed: true`) instead of creating another; the SDK itself never retries a
`POST`.

```ts
const current = await tf.ephemeralForms.get(request.id);
if (current.status === "completed") {
  console.log(current.response); // { decision: "approve", amount: 1200 }: numbers, booleans, string arrays
  for (const file of current.files) {
    const res = await tf.ephemeralForms.downloadFile(current.id, file.file_key);
    await saveFile(file.filename, await res.arrayBuffer()); // a standard Response; stream res.body if large
  }
}

const pending = await tf.ephemeralForms.list({ status: "pending", limit: 20 }); // cursor-paginated

try {
  await tf.ephemeralForms.cancel(request.id); // the link stops working at once
} catch (error) {
  if (error instanceof TryFormError && error.code === "not_pending") {
    // 409: already completed, expired or cancelled (error.details.status)
  }
}
```

Status is `pending` until the link is answered, cancelled or expires (`completed`, `cancelled`,
`expired`, all terminal). Each file in `files` has `filename`, `content_type`, `size`, `field` and the
`file_key` for `downloadFile`, which throws `404 not_found`, or `410 file_retention_expired` once the
retention period has ended. Finished requests are cleaned up automatically, so there is no `delete`. Prefer
the webhook to polling `get`.

### Ephemeral webhooks

TryForm POSTs `ephemeral.completed`, `ephemeral.expired` or `ephemeral.cancelled` to the request's
`callback_url`, signed with its `callback_secret`, and the events narrow on `event.type`:

```ts
import { isTruncatedWebhookData, verifyWebhookRequest } from "tryform/webhooks";

export async function POST(request: Request) {
  const event = await verifyWebhookRequest(request, { secret: process.env.TRYFORM_CALLBACK_SECRET! });

  switch (event.type) {
    case "ephemeral.completed": {
      if (isTruncatedWebhookData(event.data)) break; // > 512 KB: read it with tf.ephemeralForms.get
      const { ephemeral_form_id, context, fields, files } = event.data;
      await approveInvoice(context?.invoice_id, fields.decision, fields.amount);
      for (const file of files) console.log(file.field, file.filename, file.file_key);
      break;
    }
    case "ephemeral.expired":
      console.log("No answer by", event.data.expired_at);
      break;
    case "ephemeral.cancelled":
      console.log("Cancelled at", event.data.cancelled_at);
      break;
  }
  return new Response(null, { status: 204 });
}
```

## Webhook verification

TryForm signs webhooks with [Standard Webhooks](https://www.standardwebhooks.com/) headers
(`webhook-id`, `webhook-timestamp`, `webhook-signature`).

> **Signing key:** the HMAC key is the UTF-8 text of your secret after the `whsec_` prefix, **not**
> base64-decoded bytes. Generic Standard Webhooks libraries base64-decode the secret and reject TryForm
> signatures. Use `verifyWebhook` from this package.

Always verify the **raw** body: re-serialised JSON won't match the signature.

### Next.js App Router

```ts
// app/api/webhooks/tryform/route.ts
import { verifyWebhookRequest, TryFormWebhookSignatureError } from "tryform/webhooks";

export async function POST(request: Request) {
  try {
    const event = await verifyWebhookRequest(request, { secret: process.env.TRYFORM_WEBHOOK_SECRET! });
    if (event.type === "submission.created") {
      // event.data.fields, event.data.meta.utm, …
    }
    return new Response(null, { status: 204 });
  } catch (error) {
    if (error instanceof TryFormWebhookSignatureError) return new Response(error.reason, { status: 400 });
    throw error;
  }
}
```

### Cloudflare Workers

```ts
import { verifyWebhookRequest } from "tryform/webhooks";

export default {
  async fetch(request: Request, env: { TRYFORM_WEBHOOK_SECRET: string }, ctx: ExecutionContext) {
    try {
      const event = await verifyWebhookRequest(request, { secret: env.TRYFORM_WEBHOOK_SECRET });
      ctx.waitUntil(handle(event)); // respond within 10 seconds, work afterwards
      return new Response(null, { status: 204 });
    } catch {
      return new Response("invalid signature", { status: 400 });
    }
  },
};
```

### Express

```ts
import express from "express";
import { verifyWebhook } from "tryform/webhooks";

const app = express();

// Keep the body raw.
app.post("/webhooks/tryform", express.raw({ type: "application/json" }), async (req, res) => {
  try {
    const event = await verifyWebhook({
      rawBody: req.body, // Buffer
      headers: req.headers,
      secret: process.env.TRYFORM_WEBHOOK_SECRET!,
    });
    res.sendStatus(204);
  } catch {
    res.sendStatus(400);
  }
});
```

`verifyWebhook` accepts a `string`, `Uint8Array`/`Buffer` or `ArrayBuffer` body and a `Headers` object or
any plain header record (case-insensitive). It rejects timestamps more than `toleranceSeconds` (default
300) from now. Events are typed as a union of `submission.created`, `submission.spam`, `endpoint.test` and
the [`ephemeral.*` callbacks](#ephemeral-webhooks); deduplicate on `event.id`, which stays the same across
retries.

## Zod schemas

Describe a form once in Zod, validate submissions locally, and push the same definition to TryForm.

```ts
import { z } from "zod";
import { TryForm } from "tryform";
import { tfField, zodToTryFormSchema } from "tryform/zod";

const contact = z.object({
  name: z.string().max(120).describe("Your name"),
  email: z.string().email(),
  company: z.string().optional(),
  plan: tfField.radio([{ value: "starter", label: "Starter" }, { value: "pro", label: "Pro" }]),
  team_size: z.number().int().min(1),
  message: tfField.textarea(z.string().max(2000)),
  ref: tfField.hidden({ prefillParam: "ref" }),
});

const schema = zodToTryFormSchema({
  title: "Contact sales",
  schema: contact,
  settings: { strictValidation: true },
});

await new TryForm(process.env.TRYFORM_API_KEY).forms.sync("frm_…", schema);

contact.parse(answers); // the tfField helpers are ordinary Zod schemas
```

| Zod | TryForm field |
| --- | --- |
| `z.string()` | `text` (`.max()` → `maxLength`, `.regex()` → `validation.regex`) |
| `z.string().email()` / `.url()` | `email` / `url` |
| `z.number()`, `z.coerce.number()` | `number` (`.min()`/`.max()` → `validation`) |
| `z.enum([...])`, `z.nativeEnum`, unions of literals | `select` |
| `z.array(z.enum([...]))` | `checkboxes` (`.min()`/`.max()` → `minChoices`/`maxChoices`) |
| `z.boolean()` | `checkbox`, not required |
| `z.literal(true)` | `checkbox` that must be ticked |
| `z.date()`, `z.coerce.date()`, `z.string().date()` | `date` |

The object key is the Field Key (`name`) and must be lowercase letters, digits and underscores. The label
comes from `.describe()`, else the title-cased key. A field is required unless it's `.optional()`,
`.nullable()` or has a `.default()`. `.transform()` and `.pipe()` are converted by their input type.

Helpers: `tfField.textarea`, `phone`, `radio`, `select`, `checkboxes`, `scale({ min, max, minLabel, maxLabel })`,
`file({ accept, maxSizeMb })`, `hidden({ defaultValue, prefillParam, allowUrlPrefill })`,
`withConditions(schema, rules, "all" | "any")` and `meta(schema, { label, description, placeholder })`.

### Multi-step forms with conditional logic

```ts
const schema = zodToTryFormSchema({
  title: "Onboarding",
  layout: "stepped",
  steps: [
    {
      id: "about",
      title: "About you",
      schema: z.object({
        role: tfField.radio(["developer", "designer", "other"]),
        role_other: tfField.withConditions(z.string().optional(), [
          { field: "role", operator: "equals", value: "other" },
        ]),
      }),
    },
    {
      id: "team",
      title: "Your team",
      conditions: [{ field: "role", operator: "not_equals", value: "other" }],
      schema: z.object({ team_size: z.number().min(1) }),
    },
  ],
});
```

Rules read earlier fields only, and the first step is always shown, so it can't have `conditions`.
`zodToTryFormSchema` throws a `TryFormSchemaError` naming the offending path for anything TryForm can't
store as written.

## Links

- Website: [tryform.io](https://tryform.io)
- Documentation: [docs.tryform.io](https://docs.tryform.io)
- Issues: [github.com/tryform/tryform-js/issues](https://github.com/tryform/tryform-js/issues)

## License

[MIT](./LICENSE)
