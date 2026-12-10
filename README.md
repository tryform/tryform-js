# tryform

The official TypeScript SDK for [TryForm](https://tryform.io): submit to forms, upload files straight to
storage, verify webhook signatures, manage forms over the REST API, and generate form schemas from Zod.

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
300) from now. Events are typed as a union of `submission.created`, `submission.spam` and
`endpoint.test`; deduplicate on `event.id`, which stays the same across retries.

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
