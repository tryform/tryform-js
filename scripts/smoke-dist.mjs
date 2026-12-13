// Post-build smoke test of the published files: ESM and CJS entrypoints load, export what the
// docs promise, share one copy of the error classes, and the root entry never loads `zod`.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));

assert.equal(pkg.dependencies, undefined, "tryform must have no runtime dependencies");

const expected = {
  tryform: ["TryForm", "TryFormError", "TryFormValidationError", "TryFormWebhookSignatureError", "TryFormTimeoutError"],
  "tryform/webhooks": [
    "verifyWebhook",
    "verifyWebhookRequest",
    "signWebhookPayload",
    "TryFormWebhookSignatureError",
    "isEphemeralWebhookEvent",
  ],
  "tryform/zod": ["zodToTryFormSchema", "tfField", "zodFieldToTryFormField", "TryFormSchemaError"],
  "tryform/errors": ["TryFormError", "TryFormValidationError", "TryFormWebhookSignatureError", "TryFormTimeoutError"],
};

for (const [specifier, names] of Object.entries(expected)) {
  const esm = await import(specifier);
  const cjs = require(specifier);
  for (const name of names) {
    assert.equal(typeof esm[name] === "function" || typeof esm[name] === "object", true, `ESM ${specifier} exports ${name}`);
    assert.equal(typeof cjs[name] === "function" || typeof cjs[name] === "object", true, `CJS ${specifier} exports ${name}`);
  }
}

const rootEsm = await import("tryform");
const errorsEsm = await import("tryform/errors");
const webhooksEsm = await import("tryform/webhooks");
assert.equal(rootEsm.TryFormError, errorsEsm.TryFormError, "ESM: one TryFormError class across entrypoints");
assert.equal(webhooksEsm.TryFormWebhookSignatureError, errorsEsm.TryFormWebhookSignatureError);
const rootCjs = require("tryform");
const errorsCjs = require("tryform/errors");
assert.equal(rootCjs.TryFormError, errorsCjs.TryFormError, "CJS: one TryFormError class across entrypoints");

// Every client exposes the ephemeral forms resource from both builds.
for (const TryForm of [rootEsm.TryForm, require("tryform").TryForm]) {
  const ephemeral = new TryForm({ apiKey: "tf_live_x", fetch: async () => new Response("{}") }).ephemeralForms;
  for (const method of ["create", "get", "list", "cancel", "downloadFile"]) {
    assert.equal(typeof ephemeral[method], "function", `ephemeralForms.${method}`);
  }
  assert.equal("delete" in ephemeral, false, "ephemeralForms has no delete()");
}

const err = new errorsEsm.TryFormValidationError({ fieldErrors: { email: "bad" } });
assert.ok(err instanceof rootEsm.TryFormError && err instanceof Error);
assert.equal(err.name, "TryFormValidationError");

for (const file of ["index.js", "index.cjs", "webhooks.js", "webhooks.cjs", "errors.js", "errors.cjs"]) {
  const source = readFileSync(new URL(`../dist/${file}`, import.meta.url), "utf8");
  assert.ok(!/from ['"]zod['"]|require\(['"]zod['"]\)/.test(source), `${file} must not import zod`);
}

// The webhook verifier works from the built ESM and CJS files.
for (const mod of [webhooksEsm, require("tryform/webhooks")]) {
  const rawBody = '{"id":"dlv_1","type":"endpoint.test","timestamp":"t","api_version":"2026-10-30","data":{"message":"m","timestamp":"t"}}';
  const signature = await mod.signWebhookPayload({ secret: "whsec_x", msgId: "dlv_1", timestamp: 100, rawBody });
  const event = await mod.verifyWebhook({
    rawBody,
    headers: { "webhook-id": "dlv_1", "webhook-timestamp": "100", "webhook-signature": signature },
    secret: "whsec_x",
    nowSeconds: 100,
  });
  assert.equal(event.type, "endpoint.test");
}

console.log("dist smoke test passed");
