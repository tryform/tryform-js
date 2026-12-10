/**
 * Strict structural check for `FormSchemaV2`, encoding the invariants TryForm's schema
 * normaliser enforces (documented in the v1 OpenAPI `FormDefinition` / `FormStep` /
 * `FormField` / `FieldCondition` components). A schema passing this check is stored as-is.
 */
import type { FormSchemaV2 } from "../src/schema-types";

const FIELD_TYPES = new Set([
  "text", "textarea", "email", "phone", "url", "number", "date", "radio",
  "checkboxes", "checkbox", "select", "scale", "file", "heading", "hidden",
]);
const OPERATORS = new Set(["equals", "not_equals", "contains", "not_empty", "empty", "gt", "lt"]);
const FIELD_KEYS = new Set([
  "id", "name", "type", "label", "description", "placeholder", "required", "options", "maxLength",
  "scaleMin", "scaleMax", "scaleMinLabel", "scaleMaxLabel", "validation", "conditions", "conditionMatch",
  "defaultValue", "prefillParam", "allowUrlPrefill",
]);
const STEP_KEYS = new Set(["id", "title", "description", "fields", "conditions", "conditionMatch"]);
const ROOT_KEYS = new Set(["version", "title", "description", "layout", "direction", "theme", "steps", "settings"]);
const SETTINGS_KEYS = new Set([
  "autoSaveDraft", "thankYouTitle", "thankYouMessage", "orgDisplayName", "orgMonogram", "strictValidation", "captureUtm",
]);
const VALIDATION_KEYS = new Set(["min", "max", "minChoices", "maxChoices", "regex"]);
const KEY_RE = /^[a-z0-9](?:[a-z0-9_]*[a-z0-9])?$/;
const PREFILL_RE = /^[A-Za-z0-9_.-]{1,64}$/;

function fail(path: string, message: string): never {
  throw new Error(`FormSchemaV2 violation at ${path}: ${message}`);
}

function onlyKeys(value: object, allowed: Set<string>, path: string) {
  for (const key of Object.keys(value)) if (!allowed.has(key)) fail(path, `unexpected key "${key}"`);
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.trim().length > 0 && value === value.trim();
}

function checkConditions(conditions: unknown, earlier: Set<string>, path: string) {
  if (!Array.isArray(conditions) || conditions.length === 0) fail(path, "conditions must be a non-empty array");
  conditions.forEach((c, i) => {
    const at = `${path}[${i}]`;
    onlyKeys(c, new Set(["field", "operator", "value"]), at);
    if (!earlier.has(c.field)) fail(at, `reads "${c.field}", not an earlier field`);
    if (!OPERATORS.has(c.operator)) fail(at, `bad operator ${c.operator}`);
    const needsValue = c.operator !== "empty" && c.operator !== "not_empty";
    if (needsValue) {
      const ok =
        typeof c.value === "string" ||
        typeof c.value === "number" ||
        typeof c.value === "boolean" ||
        (Array.isArray(c.value) && c.value.every((v: unknown) => typeof v === "string"));
      if (!ok) fail(at, "value must be string, number, boolean or string[]");
    } else if ("value" in c) {
      fail(at, "empty/not_empty take no value");
    }
  });
}

export function assertFormSchemaV2(schema: FormSchemaV2): void {
  onlyKeys(schema, ROOT_KEYS, "$");
  if (schema.version !== 2) fail("$.version", "must be 2");
  if (!isNonEmptyString(schema.title)) fail("$.title", "must be a trimmed non-empty string");
  if (schema.description !== undefined && !isNonEmptyString(schema.description)) fail("$.description", "trimmed string");
  if (schema.layout !== "stepped" && schema.layout !== "classic") fail("$.layout", "stepped | classic");
  if (!["auto", "ltr", "rtl"].includes(schema.direction)) fail("$.direction", "auto | ltr | rtl");
  onlyKeys(schema.theme, new Set(["accentColor", "coverStyle"]), "$.theme");
  if (!/^#[0-9A-F]{6}$/.test(schema.theme.accentColor)) fail("$.theme.accentColor", "uppercase #RRGGBB");
  if (!["none", "soft-tint", "editorial-grid", "warm-paper"].includes(schema.theme.coverStyle)) fail("$.theme.coverStyle", "enum");
  if (schema.settings !== undefined) {
    onlyKeys(schema.settings, SETTINGS_KEYS, "$.settings");
    for (const key of ["autoSaveDraft", "strictValidation", "captureUtm"] as const) {
      const v = schema.settings[key];
      if (v !== undefined && typeof v !== "boolean") fail(`$.settings.${key}`, "boolean");
    }
  }
  if (!Array.isArray(schema.steps) || schema.steps.length === 0) fail("$.steps", "at least one step");

  const stepIds = new Set<string>();
  const names = new Set<string>();
  const ids = new Set<string>();
  schema.steps.forEach((step, si) => {
    const sp = `$.steps[${si}]`;
    onlyKeys(step, STEP_KEYS, sp);
    if (!KEY_RE.test(step.id) || stepIds.has(step.id)) fail(`${sp}.id`, "sanitised, unique");
    stepIds.add(step.id);
    if (!isNonEmptyString(step.title)) fail(`${sp}.title`, "trimmed non-empty");
    if (si === 0 && (step.conditions !== undefined || step.conditionMatch !== undefined)) {
      fail(sp, "the first step must not have conditions");
    }
    if (step.conditions !== undefined) checkConditions(step.conditions, new Set(names), `${sp}.conditions`);
    if (step.conditionMatch !== undefined) {
      if (step.conditions === undefined) fail(sp, "conditionMatch without conditions");
      if (step.conditionMatch !== "all" && step.conditionMatch !== "any") fail(sp, "all | any");
    }

    step.fields.forEach((f, fi) => {
      const fp = `${sp}.fields[${fi}]`;
      onlyKeys(f, FIELD_KEYS, fp);
      if (!KEY_RE.test(f.name) || names.has(f.name)) fail(`${fp}.name`, "sanitised, unique Field Key");
      if (!KEY_RE.test(f.id) || ids.has(f.id)) fail(`${fp}.id`, "sanitised, unique id");
      if (!FIELD_TYPES.has(f.type)) fail(`${fp}.type`, `unknown ${f.type}`);
      if (!isNonEmptyString(f.label)) fail(`${fp}.label`, "trimmed non-empty");
      if (f.required !== undefined && typeof f.required !== "boolean") fail(`${fp}.required`, "boolean");
      if (f.type === "hidden" && ("required" in f || "placeholder" in f)) fail(fp, "hidden fields take no required/placeholder");
      if (f.defaultValue !== undefined && (f.type !== "hidden" || f.defaultValue.length > 500 || f.defaultValue.length === 0)) {
        fail(`${fp}.defaultValue`, "hidden only, 1-500 chars");
      }
      if (f.prefillParam !== undefined && (!PREFILL_RE.test(f.prefillParam) || f.prefillParam.startsWith("_"))) {
        fail(`${fp}.prefillParam`, "invalid parameter name");
      }
      if ((f.type === "file" || f.type === "heading") && (f.prefillParam !== undefined || f.allowUrlPrefill !== undefined)) {
        fail(fp, "file/heading fields can't be prefilled");
      }
      if (["radio", "checkboxes", "select"].includes(f.type)) {
        if (!Array.isArray(f.options) || f.options.length === 0 || !f.options.every((o) => typeof o === "string" && o)) {
          fail(`${fp}.options`, "non-empty string list");
        }
      } else if (f.options !== undefined) {
        fail(`${fp}.options`, `not used by ${f.type}`);
      }
      if (f.maxLength !== undefined && (!Number.isInteger(f.maxLength) || f.maxLength <= 0)) fail(`${fp}.maxLength`, "positive int");
      if (f.validation !== undefined) {
        onlyKeys(f.validation, VALIDATION_KEYS, `${fp}.validation`);
        if (Object.keys(f.validation).length === 0) fail(`${fp}.validation`, "empty object is dropped by TryForm");
      }
      if (f.type === "scale" && !(Number.isFinite(f.scaleMin) && Number.isFinite(f.scaleMax))) fail(fp, "scale needs scaleMin/scaleMax");
      if (f.conditions !== undefined) checkConditions(f.conditions, new Set(names), `${fp}.conditions`);
      if (f.conditionMatch !== undefined && f.conditions === undefined) fail(fp, "conditionMatch without conditions");
      names.add(f.name);
      ids.add(f.id);
    });
  });
}
