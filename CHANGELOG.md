# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/).

## [0.2.0] - 2026-12-14

### Added

- `tf.ephemeralForms` for one-time ephemeral form links (`/v1/ephemeral-forms`):
  - `create(input, { idempotencyKey })`: exactly one of `fields`, `steps` or `schema`; `locale`
    (`"en" | "ar"`), `prefill`, `context`, `expires_in_seconds` or `expires_at`, `file_retention_days`,
    `callback_url`, `callback_secret`. `idempotencyKey` is sent as `Idempotency-Key`; the result has
    `replayed: true` when the API returned the original request (HTTP 200) instead of creating one.
  - `get(id)`, `list({ status, limit, cursor })` and `cancel(id)` (`409 not_pending` once terminal).
  - `downloadFile(id, fileKey)`: streams an uploaded file as a standard `Response`; `404` and
    `410 file_retention_expired` throw `TryFormError`.
- Types: `EphemeralForm`, `EphemeralFormCreated`, `EphemeralFile` (with `filename`; there is no `name`),
  `EphemeralFormStatus`, `EphemeralFormLocale`, `CreateEphemeralFormInput`, `CreateEphemeralFormOptions`,
  `ListEphemeralFormsParams`, `EphemeralShorthandField`, `EphemeralShorthandStep`.
- `ephemeral:read` and `ephemeral:write` in `ApiKeyScope`.
- `tryform/webhooks`: `ephemeral.completed`, `ephemeral.expired` and `ephemeral.cancelled` events
  (`EphemeralCompletedEvent`, `EphemeralExpiredEvent`, `EphemeralCancelledEvent`, their `data` types and the
  `EphemeralWebhookEvent` union) in `TryFormWebhookEvent`, plus the `isEphemeralWebhookEvent` guard.

### Changed

- `TryFormWebhookEvent` now includes the three `ephemeral.*` events. `switch` statements that assert
  exhaustiveness with `never` need cases (or a `default`) for them.

## [0.1.0] - 2026-12-10

First public release.

### Added

- `TryForm` client for the v1 REST API: forms (`list`, `get`, `create`, `update`, `delete`, `stats`,
  `sync`), submissions (`list`, `get`, `delete`), webhook endpoints (`list`, `get`, `create`, `update`,
  `delete`, `listDeliveries`, `replayDelivery`) and `workspace.get`.
- Public form endpoints without an API key: `forms.getSchema`, `submissions.submit` (UTM attribution,
  Turnstile, `_subject`, `_replyto`, test mode) and `uploads.presign` / `uploads.uploadFile` for direct
  uploads to storage.
- Timeouts, `GET`-only retries with exponential backoff and jitter, custom `fetch` injection.
- Typed errors: `TryFormError`, `TryFormValidationError` (HTTP 422 `fieldErrors`),
  `TryFormTimeoutError`, `TryFormWebhookSignatureError`.
- `tryform/webhooks`: `verifyWebhook` and `verifyWebhookRequest` using Web Crypto, with a typed
  `TryFormWebhookEvent` union.
- `tryform/zod`: `zodToTryFormSchema` and `tfField` helpers producing `FormSchemaV2`, for Zod 3.23+ and
  Zod 4.

[0.2.0]: https://github.com/tryform/tryform-js/releases/tag/v0.2.0
[0.1.0]: https://github.com/tryform/tryform-js/releases/tag/v0.1.0
