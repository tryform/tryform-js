/**
 * Zod → TryForm schema conversion. Build a form schema from the same Zod objects you use to
 * validate submissions, then push it with `tf.forms.sync(formId, schema)`.
 *
 * Works with Zod 3.23+ and Zod 4 (including `zod/v3` and `zod/mini`-free classic schemas) by
 * reading each schema's internal definition; nothing here relies on Zod's private classes.
 */
import { z } from "zod";
import type {
  ConditionMatchMode,
  FieldCondition,
  FieldConditionOperator,
  FormCoverStyle,
  FormDirection,
  FormField,
  FormFieldType,
  FormLayoutMode,
  FormSchemaV2,
  FormSettings,
  FormStep,
  FormTheme,
} from "./schema-types";
import type { TryFormFileReference } from "./webhook-types";

export type * from "./schema-types";

/** Anything with Zod's `parse`. */
export interface ZodSchemaLike {
  parse(data: unknown): unknown;
}

/** A `z.object(...)` from Zod 3 or 4. */
export interface ZodObjectLike extends ZodSchemaLike {
  readonly shape: Record<string, unknown>;
}

/** TryForm metadata carried by `tfField.*` schemas. */
export interface TryFormFieldMeta {
  type?: FormFieldType;
  label?: string;
  description?: string;
  placeholder?: string;
  /** Choices as sent to TryForm (`value` or `value|Label`). */
  options?: string[];
  scaleMin?: number;
  scaleMax?: number;
  scaleMinLabel?: string;
  scaleMaxLabel?: string;
  defaultValue?: string;
  prefillParam?: string;
  allowUrlPrefill?: boolean;
  conditions?: FieldCondition[];
  conditionMatch?: ConditionMatchMode;
  /** `tfField.file` only; checked by local `.parse()` (TryForm sets file limits per form). */
  accept?: string[];
  /** `tfField.file` only; checked by local `.parse()` (TryForm sets file limits per form). */
  maxSizeMb?: number;
}

/** A choice: a plain value, or a submitted value with a different display label. */
export type ChoiceOption<V extends string = string> = V | { value: V; label: string };

/** Thrown when a Zod schema can't be expressed as a TryForm schema. */
export class TryFormSchemaError extends Error {
  /** Dotted path of the offending field or step, e.g. `steps[1].fields.email`. */
  readonly path: string | undefined;

  constructor(message: string, path?: string) {
    super(path ? `${path}: ${message}` : message);
    Object.setPrototypeOf(this, new.target.prototype);
    this.name = "TryFormSchemaError";
    this.path = path;
  }
}

// ---------------------------------------------------------------------------
// Metadata storage
// ---------------------------------------------------------------------------

/**
 * Metadata lives under a symbol key on the schema's definition object. Zod copies definitions
 * with object spread when it derives schemas (`.describe()`, `.max()`, …), and spread copies
 * symbol keys, so the metadata survives chaining in both Zod 3 and Zod 4. Symbol keys are
 * invisible to `JSON.stringify` and to Zod's own parsing.
 */
const META = Symbol.for("tryform.zod.field");

type AnyDef = Record<string | symbol, unknown>;

function defOf(schema: unknown): AnyDef | undefined {
  if (!schema || typeof schema !== "object") return undefined;
  const v4 = (schema as { _zod?: { def?: AnyDef } })._zod?.def;
  if (v4) return v4;
  return (schema as { _def?: AnyDef })._def;
}

function isZodSchema(value: unknown): value is ZodSchemaLike {
  return Boolean(defOf(value)) && typeof (value as ZodSchemaLike).parse === "function";
}

/** Returns a copy of `schema` carrying `meta` merged over any metadata it already had. */
function withMeta<T extends ZodSchemaLike>(schema: T, meta: TryFormFieldMeta): T {
  if (!isZodSchema(schema)) {
    throw new TypeError("tfField helpers expect a Zod schema");
  }
  const def = defOf(schema)!;
  const merged: TryFormFieldMeta = { ...(def[META] as TryFormFieldMeta | undefined), ...stripUndefined(meta) };
  const nextDef = { ...def, [META]: merged };
  const v4 = schema as unknown as { _zod?: unknown; clone?: (def: AnyDef) => T };
  if (v4._zod && typeof v4.clone === "function") return v4.clone(nextDef);
  const Ctor = (schema as unknown as { constructor: new (def: AnyDef) => T }).constructor;
  return new Ctor(nextDef);
}

/** The TryForm metadata attached to a schema by `tfField.*`, merged across wrappers. */
export function getTryFormFieldMeta(schema: unknown): TryFormFieldMeta | undefined {
  const metas: TryFormFieldMeta[] = [];
  let current: unknown = schema;
  for (let depth = 0; current && depth < 32; depth++) {
    const meta = defOf(current)?.[META] as TryFormFieldMeta | undefined;
    if (meta) metas.push(meta);
    current = unwrapOnce(current)?.inner;
  }
  if (metas.length === 0) return undefined;
  // Inner metadata first, outer wrappers override.
  return Object.assign({}, ...metas.reverse()) as TryFormFieldMeta;
}

function stripUndefined<T extends object>(value: T): T {
  const out: Record<string, unknown> = {};
  for (const [key, v] of Object.entries(value)) if (v !== undefined) out[key] = v;
  return out as T;
}

// ---------------------------------------------------------------------------
// Introspection (Zod 3 `_def.typeName` and Zod 4 `_zod.def.type`)
// ---------------------------------------------------------------------------

type Kind =
  | "string"
  | "number"
  | "boolean"
  | "date"
  | "enum"
  | "nativeEnum"
  | "literal"
  | "array"
  | "object"
  | "union"
  | "optional"
  | "nullable"
  | "default"
  | "prefault"
  | "catch"
  | "readonly"
  | "nonoptional"
  | "pipe"
  | "effects"
  | "branded"
  | "lazy"
  | "unknown";

const V3_KINDS: Record<string, Kind> = {
  ZodString: "string",
  ZodNumber: "number",
  ZodBoolean: "boolean",
  ZodDate: "date",
  ZodEnum: "enum",
  ZodNativeEnum: "nativeEnum",
  ZodLiteral: "literal",
  ZodArray: "array",
  ZodObject: "object",
  ZodUnion: "union",
  ZodOptional: "optional",
  ZodNullable: "nullable",
  ZodDefault: "default",
  ZodCatch: "catch",
  ZodReadonly: "readonly",
  ZodPipeline: "pipe",
  ZodEffects: "effects",
  ZodBranded: "branded",
  ZodLazy: "lazy",
};

function kindOf(schema: unknown): Kind {
  const def = defOf(schema);
  if (!def) return "unknown";
  if (typeof def.typeName === "string") return V3_KINDS[def.typeName] ?? "unknown";
  if (typeof def.type === "string") {
    const t = def.type;
    const known: Kind[] = [
      "string", "number", "boolean", "date", "enum", "literal", "array", "object", "union",
      "optional", "nullable", "default", "prefault", "catch", "readonly", "nonoptional", "pipe", "lazy",
    ];
    return (known as string[]).includes(t) ? (t as Kind) : "unknown";
  }
  return "unknown";
}

interface Unwrapped {
  inner: unknown;
  /** Whether this wrapper makes the field optional (`undefined`/`null`/defaulted accepted). */
  optional?: boolean;
  /** Whether this wrapper forces the field to be present (`.nonoptional()`). */
  required?: boolean;
  defaultValue?: unknown;
}

function unwrapOnce(schema: unknown): Unwrapped | undefined {
  const def = defOf(schema);
  if (!def) return undefined;
  switch (kindOf(schema)) {
    case "optional":
    case "nullable":
      return { inner: def.innerType, optional: true };
    case "default":
    case "prefault": {
      const raw = def.defaultValue;
      const value = typeof raw === "function" && def.typeName ? (raw as () => unknown)() : raw;
      return { inner: def.innerType, optional: true, defaultValue: value };
    }
    case "catch":
    case "readonly":
      return { inner: def.innerType };
    case "nonoptional":
      return { inner: def.innerType, required: true };
    case "pipe":
      // Input side of `.pipe()` / `.transform()`: that's what respondents submit.
      return { inner: def.in };
    case "effects":
      return { inner: def.schema };
    case "branded":
      return { inner: def.type };
    case "lazy":
      return { inner: typeof def.getter === "function" ? (def.getter as () => unknown)() : undefined };
    default:
      return undefined;
  }
}

interface Analysed {
  base: unknown;
  optional: boolean;
  defaultValue?: unknown;
  description?: string;
}

function analyse(schema: unknown): Analysed {
  let current = schema;
  let optional = false;
  let forcedRequired = false;
  let defaultValue: unknown;
  let description: string | undefined;
  for (let depth = 0; depth < 32; depth++) {
    description ??= descriptionOf(current);
    const step = unwrapOnce(current);
    if (!step) break;
    if (step.required && !optional) forcedRequired = true;
    if (step.optional && !forcedRequired) optional = true;
    if (step.defaultValue !== undefined && defaultValue === undefined) defaultValue = step.defaultValue;
    current = step.inner;
  }
  return {
    base: current,
    optional,
    ...(defaultValue !== undefined ? { defaultValue } : {}),
    ...(description ? { description } : {}),
  };
}

function descriptionOf(schema: unknown): string | undefined {
  try {
    const value = (schema as { description?: unknown })?.description;
    if (typeof value === "string" && value.trim()) return value.trim();
  } catch {
    // ignore getter failures
  }
  const fromDef = defOf(schema)?.description;
  return typeof fromDef === "string" && fromDef.trim() ? fromDef.trim() : undefined;
}

interface StringInfo {
  formats: Set<string>;
  maxLength?: number;
  regex?: string;
}

function stringInfo(schema: unknown): StringInfo {
  const def = defOf(schema)!;
  const info: StringInfo = { formats: new Set() };
  if (typeof def.format === "string") info.formats.add(def.format);
  for (const check of (def.checks as unknown[] | undefined) ?? []) {
    const v4 = defOf(check);
    if (v4 && typeof v4.check === "string") {
      if (v4.check === "string_format" && typeof v4.format === "string") {
        info.formats.add(v4.format);
        if (v4.format === "regex" && v4.pattern instanceof RegExp) info.regex = v4.pattern.source;
      } else if (v4.check === "max_length" && typeof v4.maximum === "number") {
        info.maxLength = minDefined(info.maxLength, v4.maximum);
      } else if (v4.check === "length_equals" && typeof v4.length === "number") {
        info.maxLength = minDefined(info.maxLength, v4.length);
      }
      continue;
    }
    const v3 = check as { kind?: string; value?: number; regex?: RegExp };
    switch (v3.kind) {
      case "email":
      case "url":
      case "date":
        info.formats.add(v3.kind);
        break;
      case "max":
      case "length":
        if (typeof v3.value === "number") info.maxLength = minDefined(info.maxLength, v3.value);
        break;
      case "regex":
        if (v3.regex instanceof RegExp) info.regex = v3.regex.source;
        break;
    }
  }
  return info;
}

function numberBounds(schema: unknown): { min?: number; max?: number } {
  const def = defOf(schema)!;
  const out: { min?: number; max?: number } = {};
  for (const check of (def.checks as unknown[] | undefined) ?? []) {
    const v4 = defOf(check);
    if (v4 && typeof v4.check === "string") {
      if (typeof v4.value !== "number" || v4.inclusive === false) continue;
      if (v4.check === "greater_than") out.min = maxDefined(out.min, v4.value);
      if (v4.check === "less_than") out.max = minDefined(out.max, v4.value);
      continue;
    }
    const v3 = check as { kind?: string; value?: number; inclusive?: boolean };
    if (typeof v3.value !== "number" || v3.inclusive === false) continue;
    if (v3.kind === "min") out.min = maxDefined(out.min, v3.value);
    if (v3.kind === "max") out.max = minDefined(out.max, v3.value);
  }
  return out;
}

function arrayInfo(schema: unknown): { element: unknown; min?: number; max?: number } {
  const def = defOf(schema)!;
  const out: { element: unknown; min?: number; max?: number } = { element: def.element ?? def.type };
  const v3Min = def.minLength as { value?: number } | null | undefined;
  const v3Max = def.maxLength as { value?: number } | null | undefined;
  const v3Exact = def.exactLength as { value?: number } | null | undefined;
  if (typeof v3Min?.value === "number") out.min = v3Min.value;
  if (typeof v3Max?.value === "number") out.max = v3Max.value;
  if (typeof v3Exact?.value === "number") out.min = out.max = v3Exact.value;
  for (const check of (def.checks as unknown[] | undefined) ?? []) {
    const v4 = defOf(check);
    if (!v4) continue;
    if (v4.check === "min_length" && typeof v4.minimum === "number") out.min = v4.minimum;
    if (v4.check === "max_length" && typeof v4.maximum === "number") out.max = v4.maximum;
    if (v4.check === "length_equals" && typeof v4.length === "number") out.min = out.max = v4.length;
  }
  return out;
}

/** String choices of an enum, native enum, literal or union of string literals; else undefined. */
function choiceValues(schema: unknown): string[] | undefined {
  const { base } = analyse(schema);
  const def = defOf(base);
  if (!def) return undefined;
  switch (kindOf(base)) {
    case "enum": {
      const options = (base as { options?: unknown }).options;
      if (Array.isArray(options)) return options.map(String);
      if (def.entries && typeof def.entries === "object") return Object.values(def.entries).map(String);
      return undefined;
    }
    case "nativeEnum": {
      const values = def.values as Record<string, string | number>;
      return Object.keys(values)
        .filter((k) => typeof values[values[k] as string] !== "number")
        .map((k) => String(values[k]));
    }
    case "literal": {
      const values = Array.isArray(def.values) ? def.values : [def.value];
      return values.every((v) => typeof v === "string" || typeof v === "number") ? values.map(String) : undefined;
    }
    case "union": {
      const out: string[] = [];
      for (const option of (def.options as unknown[]) ?? []) {
        const values = choiceValues(option);
        if (!values) return undefined;
        out.push(...values);
      }
      return out;
    }
    default:
      return undefined;
  }
}

function isLiteralTrue(schema: unknown): boolean {
  const def = defOf(schema);
  if (kindOf(schema) !== "literal" || !def) return false;
  const values = Array.isArray(def.values) ? def.values : [def.value];
  return values.length === 1 && values[0] === true;
}

// ---------------------------------------------------------------------------
// Field conversion
// ---------------------------------------------------------------------------

const FIELD_KEY_RE = /^[a-z0-9](?:[a-z0-9_]*[a-z0-9])?$/;
const PREFILL_PARAM_RE = /^[A-Za-z0-9_.-]{1,64}$/;
const OPERATORS: ReadonlySet<FieldConditionOperator> = new Set([
  "equals", "not_equals", "contains", "not_empty", "empty", "gt", "lt",
]);
const DEFAULT_ACCENT_COLOR = "#4F46E5";
const MAX_HIDDEN_DEFAULT_LENGTH = 500;

/** `first_name` → `First Name`. */
function titleCase(key: string): string {
  return key
    .split("_")
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(" ");
}

/**
 * Converts one Zod schema to a TryForm field. `name` becomes the Field Key, so it must already be
 * a valid key (`[a-z0-9_]`, no leading/trailing underscore): TryForm would otherwise rename it and
 * answers would arrive under a different key than your Zod object expects.
 */
export function zodFieldToTryFormField(name: string, schema: unknown, path = name): FormField {
  if (!FIELD_KEY_RE.test(name)) {
    throw new TryFormSchemaError(
      `"${name}" is not a valid TryForm Field Key. Use lowercase letters, digits and underscores, not starting or ending with "_".`,
      path
    );
  }
  if (!isZodSchema(schema)) {
    throw new TryFormSchemaError("expected a Zod schema", path);
  }

  const meta = getTryFormFieldMeta(schema) ?? {};
  const { base, optional, defaultValue, description } = analyse(schema);
  const kind = kindOf(base);

  let type: FormFieldType;
  const field: Partial<FormField> = {};

  if (meta.type) {
    type = meta.type;
  } else {
    switch (kind) {
      case "string": {
        const info = stringInfo(base);
        if (info.formats.has("email")) type = "email";
        else if (info.formats.has("url")) type = "url";
        else if (info.formats.has("date")) type = "date";
        else type = "text";
        break;
      }
      case "number":
        type = "number";
        break;
      case "boolean":
        type = "checkbox";
        break;
      case "literal":
        if (isLiteralTrue(base)) {
          type = "checkbox";
          break;
        }
        type = "select";
        break;
      case "date":
        type = "date";
        break;
      case "enum":
      case "nativeEnum":
      case "union":
        type = "select";
        break;
      case "array": {
        if (!choiceValues(arrayInfo(base).element)) {
          throw new TryFormSchemaError("arrays must hold an enum of choices (z.array(z.enum([...])))", path);
        }
        type = "checkboxes";
        break;
      }
      default:
        throw new TryFormSchemaError(
          `unsupported Zod type "${String(defOf(base)?.typeName ?? defOf(base)?.type ?? "unknown")}". Use a string, number, boolean, date, enum, array of enum, or a tfField helper.`,
          path
        );
    }
  }

  // Choices
  if (type === "select" || type === "radio" || type === "checkboxes") {
    const options =
      meta.options ?? (type === "checkboxes" && kind === "array" ? choiceValues(arrayInfo(base).element) : choiceValues(base));
    if (!options || options.length === 0) {
      throw new TryFormSchemaError(`a ${type} field needs options (use z.enum([...]))`, path);
    }
    field.options = options;
  }

  // Constraints
  if (kind === "string" && (type === "text" || type === "textarea" || type === "phone" || type === "email" || type === "url")) {
    const info = stringInfo(base);
    if (info.maxLength !== undefined) field.maxLength = info.maxLength;
    if (info.regex !== undefined && (type === "text" || type === "textarea" || type === "phone")) {
      field.validation = { regex: info.regex };
    }
  }
  if (kind === "number" && (type === "number" || type === "scale")) {
    const bounds = numberBounds(base);
    if (type === "number" && (bounds.min !== undefined || bounds.max !== undefined)) {
      field.validation = { ...bounds };
    }
    if (type === "scale") {
      field.scaleMin = meta.scaleMin ?? bounds.min ?? 1;
      field.scaleMax = meta.scaleMax ?? bounds.max ?? 5;
    }
  }
  if (type === "scale") {
    field.scaleMin ??= meta.scaleMin ?? 1;
    field.scaleMax ??= meta.scaleMax ?? 5;
    if (meta.scaleMinLabel) field.scaleMinLabel = meta.scaleMinLabel;
    if (meta.scaleMaxLabel) field.scaleMaxLabel = meta.scaleMaxLabel;
  }
  if (type === "checkboxes" && kind === "array") {
    const info = arrayInfo(base);
    const validation: FormField["validation"] = {};
    if (info.min !== undefined && info.min > 0) validation.minChoices = info.min;
    if (info.max !== undefined) validation.maxChoices = info.max;
    if (Object.keys(validation).length > 0) field.validation = validation;
  }

  const out: FormField = {
    id: name,
    name,
    type,
    label: meta.label ?? description ?? titleCase(name),
  };
  if (meta.description) out.description = meta.description;

  if (type === "hidden") {
    const hiddenDefault =
      meta.defaultValue ?? (defaultValue !== undefined && defaultValue !== null ? String(defaultValue) : undefined);
    if (hiddenDefault !== undefined) {
      if (hiddenDefault.length > MAX_HIDDEN_DEFAULT_LENGTH) {
        throw new TryFormSchemaError(`a hidden field's defaultValue is limited to ${MAX_HIDDEN_DEFAULT_LENGTH} characters`, path);
      }
      if (hiddenDefault.length > 0) out.defaultValue = hiddenDefault;
    }
  } else if (type !== "heading") {
    // A checkbox is "required" in TryForm when it must be ticked, which `z.boolean()` doesn't demand.
    out.required = type === "checkbox" ? !optional && isLiteralTrue(base) : !optional;
    if (meta.placeholder) out.placeholder = meta.placeholder;
  }

  Object.assign(out, field);

  if (type !== "heading" && type !== "file") {
    if (meta.prefillParam !== undefined) {
      if (!PREFILL_PARAM_RE.test(meta.prefillParam) || meta.prefillParam.startsWith("_")) {
        throw new TryFormSchemaError(
          `prefillParam "${meta.prefillParam}" must be 1-64 letters, digits, "_", "." or "-", not starting with "_"`,
          path
        );
      }
      out.prefillParam = meta.prefillParam;
    }
    if (meta.allowUrlPrefill !== undefined) out.allowUrlPrefill = meta.allowUrlPrefill;
  }

  if (meta.conditions && meta.conditions.length > 0) {
    out.conditions = meta.conditions.map((c) => ({ ...c }));
    if (meta.conditionMatch) out.conditionMatch = meta.conditionMatch;
  }

  return canonicalFieldOrder(out);
}

/** Key order TryForm's normaliser writes, so a synced schema is stored byte-for-byte as sent. */
const CANONICAL_FIELD_KEYS = [
  "id", "name", "type", "label", "description", "placeholder", "required", "options", "maxLength",
  "scaleMin", "scaleMax", "scaleMinLabel", "scaleMaxLabel", "validation", "defaultValue",
  "prefillParam", "allowUrlPrefill", "conditions", "conditionMatch",
] as const satisfies readonly (keyof FormField)[];

function canonicalFieldOrder(field: FormField): FormField {
  const out: Record<string, unknown> = {};
  for (const key of CANONICAL_FIELD_KEYS) if (field[key] !== undefined) out[key] = field[key];
  return out as unknown as FormField;
}

// ---------------------------------------------------------------------------
// Form conversion
// ---------------------------------------------------------------------------

export interface ZodFormStepInput {
  /** Step id: `[a-z0-9_]`, unique. */
  id: string;
  title: string;
  description?: string;
  /** The step's fields, as a `z.object({...})`. */
  schema: ZodObjectLike;
  /** Show this step only when these rules match. Not allowed on the first step. */
  conditions?: FieldCondition[];
  /** `all` (default) or `any`. */
  conditionMatch?: ConditionMatchMode;
  /** Alias of `conditionMatch`. */
  conditionCombinator?: ConditionMatchMode;
}

interface ZodFormInputBase {
  /** Form title. Default "Untitled Form". */
  title?: string;
  description?: string;
  direction?: FormDirection;
  theme?: { accentColor?: string; coverStyle?: FormCoverStyle };
  settings?: FormSettings;
}

export interface ZodSingleStepFormInput extends ZodFormInputBase {
  /** All fields of the form, as a `z.object({...})`. */
  schema: ZodObjectLike;
  /** Default `classic`. */
  layout?: FormLayoutMode;
  /** Id of the single step. Default `step_1`. */
  stepId?: string;
  /** Title of the single step. Default "Section 1". */
  stepTitle?: string;
  steps?: never;
}

export interface ZodMultiStepFormInput extends ZodFormInputBase {
  steps: ZodFormStepInput[];
  /** Default `stepped`; `classic` shows every visible step on one page. */
  layout?: FormLayoutMode;
  schema?: never;
}

export type ZodToTryFormInput = ZodSingleStepFormInput | ZodMultiStepFormInput;

/**
 * Converts Zod object schemas to a complete TryForm `FormSchemaV2`.
 *
 * ```ts
 * const schema = zodToTryFormSchema({
 *   title: "Contact",
 *   schema: z.object({
 *     name: z.string().describe("Your name"),
 *     email: z.string().email(),
 *     message: tfField.textarea(z.string().max(2000)),
 *   }),
 *   settings: { strictValidation: true },
 * });
 * await tf.forms.sync(formId, schema);
 * ```
 *
 * @throws {TryFormSchemaError} when a field, key, step or rule can't be represented.
 */
export function zodToTryFormSchema(input: ZodToTryFormInput): FormSchemaV2 {
  if (!input || typeof input !== "object") throw new TryFormSchemaError("expected an input object");

  let stepInputs: ZodFormStepInput[];
  let defaultLayout: FormLayoutMode;
  if (Array.isArray(input.steps)) {
    if (input.steps.length === 0) throw new TryFormSchemaError("steps must not be empty", "steps");
    stepInputs = input.steps;
    defaultLayout = input.steps.length > 1 ? "stepped" : "classic";
  } else if (input.schema) {
    const single = input as ZodSingleStepFormInput;
    stepInputs = [
      { id: single.stepId ?? "step_1", title: single.stepTitle ?? "Section 1", schema: single.schema },
    ];
    defaultLayout = "classic";
  } else {
    throw new TryFormSchemaError("pass either `schema` (single step) or `steps` (multi-step)");
  }

  const stepIds = new Set<string>();
  const seenFields = new Set<string>();
  const steps: FormStep[] = [];

  stepInputs.forEach((stepInput, index) => {
    const stepPath = `steps[${index}]`;
    if (!stepInput || typeof stepInput !== "object") throw new TryFormSchemaError("expected a step object", stepPath);
    if (typeof stepInput.id !== "string" || !FIELD_KEY_RE.test(stepInput.id)) {
      throw new TryFormSchemaError(`step id "${String(stepInput.id)}" must use lowercase letters, digits and underscores`, stepPath);
    }
    if (stepIds.has(stepInput.id)) throw new TryFormSchemaError(`duplicate step id "${stepInput.id}"`, stepPath);
    stepIds.add(stepInput.id);
    if (typeof stepInput.title !== "string" || !stepInput.title.trim()) {
      throw new TryFormSchemaError("a step needs a title", stepPath);
    }
    const shape = shapeOf(stepInput.schema, `${stepPath}.schema`);

    // Step rules can only read fields of earlier steps.
    const earlierFields = new Set(seenFields);
    const step: FormStep = { id: stepInput.id, title: stepInput.title.trim(), fields: [] };
    if (stepInput.description?.trim()) step.description = stepInput.description.trim();

    const match = stepInput.conditionMatch ?? stepInput.conditionCombinator;
    if (stepInput.conditions && stepInput.conditions.length > 0) {
      if (index === 0) {
        throw new TryFormSchemaError("the first step is always shown and can't have conditions", stepPath);
      }
      step.conditions = validateConditions(stepInput.conditions, earlierFields, `${stepPath}.conditions`);
      if (match) step.conditionMatch = validateMatch(match, stepPath);
    }

    for (const [key, fieldSchema] of Object.entries(shape)) {
      const fieldPath = `${stepPath}.fields.${key}`;
      if (seenFields.has(key)) throw new TryFormSchemaError(`duplicate Field Key "${key}"`, fieldPath);
      const field = zodFieldToTryFormField(key, fieldSchema, fieldPath);
      if (field.conditions) {
        field.conditions = validateConditions(field.conditions, seenFields, `${fieldPath}.conditions`);
        if (field.conditionMatch) field.conditionMatch = validateMatch(field.conditionMatch, fieldPath);
      }
      seenFields.add(key);
      step.fields.push(field);
    }
    steps.push(step);
  });

  const theme: FormTheme = {
    accentColor: normaliseAccent(input.theme?.accentColor),
    coverStyle: input.theme?.coverStyle ?? "none",
  };

  const schema: FormSchemaV2 = {
    version: 2,
    title: input.title?.trim() || "Untitled Form",
    layout: input.layout ?? defaultLayout,
    direction: input.direction ?? "auto",
    theme,
    steps,
  };
  if (input.description?.trim()) schema.description = input.description.trim();
  if (input.settings) {
    const settings = stripUndefined({ ...input.settings });
    if (Object.keys(settings).length > 0) schema.settings = settings;
  }
  return schema;
}

function shapeOf(schema: unknown, path: string): Record<string, unknown> {
  const { base } = analyse(schema);
  const shape = (base as { shape?: unknown } | undefined)?.shape;
  if (kindOf(base) !== "object" || !shape || typeof shape !== "object") {
    throw new TryFormSchemaError("expected a z.object({...})", path);
  }
  return shape as Record<string, unknown>;
}

function validateConditions(conditions: FieldCondition[], earlier: Set<string>, path: string): FieldCondition[] {
  if (!Array.isArray(conditions)) throw new TryFormSchemaError("conditions must be an array", path);
  return conditions.map((condition, i) => {
    const at = `${path}[${i}]`;
    if (!condition || typeof condition.field !== "string" || !condition.field) {
      throw new TryFormSchemaError("a condition needs a `field`", at);
    }
    if (!OPERATORS.has(condition.operator)) {
      throw new TryFormSchemaError(`unknown operator "${String(condition.operator)}"`, at);
    }
    if (!earlier.has(condition.field)) {
      throw new TryFormSchemaError(`condition reads "${condition.field}", which is not an earlier field`, at);
    }
    const needsValue = condition.operator !== "empty" && condition.operator !== "not_empty";
    if (needsValue && condition.value === undefined) {
      throw new TryFormSchemaError(`operator "${condition.operator}" needs a value`, at);
    }
    const out: FieldCondition = { field: condition.field, operator: condition.operator };
    if (needsValue) out.value = Array.isArray(condition.value) ? condition.value.map(String) : condition.value;
    return out;
  });
}

function validateMatch(match: unknown, path: string): ConditionMatchMode {
  if (match !== "all" && match !== "any") {
    throw new TryFormSchemaError(`conditionMatch must be "all" or "any"`, path);
  }
  return match;
}

function normaliseAccent(hex: string | undefined): string {
  if (typeof hex !== "string") return DEFAULT_ACCENT_COLOR;
  const trimmed = hex.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return trimmed.toUpperCase();
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [, r, g, b] = trimmed.toUpperCase();
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  throw new TryFormSchemaError(`accentColor "${hex}" must be a hex colour like #4F46E5`, "theme.accentColor");
}

function minDefined(a: number | undefined, b: number): number {
  return a === undefined ? b : Math.min(a, b);
}

function maxDefined(a: number | undefined, b: number): number {
  return a === undefined ? b : Math.max(a, b);
}

// ---------------------------------------------------------------------------
// tfField helpers
// ---------------------------------------------------------------------------

function splitOptions<V extends string>(options: readonly ChoiceOption<V>[], helper: string): { values: V[]; rendered: string[] } {
  if (!Array.isArray(options) || options.length === 0) {
    throw new TypeError(`tfField.${helper} needs at least one option`);
  }
  const values: V[] = [];
  const rendered: string[] = [];
  for (const option of options) {
    if (typeof option === "string") {
      values.push(option as V);
      rendered.push(option);
    } else if (option && typeof option.value === "string") {
      values.push(option.value);
      rendered.push(option.label && option.label !== option.value ? `${option.value}|${option.label}` : option.value);
    } else {
      throw new TypeError(`tfField.${helper} options must be strings or { value, label }`);
    }
  }
  if (new Set(values).size !== values.length) throw new TypeError(`tfField.${helper} options must be unique`);
  return { values, rendered };
}

function enumOf<V extends string>(values: V[]): z.ZodType<V> {
  return z.enum(values as [V, ...V[]]) as unknown as z.ZodType<V>;
}

/** Whether a file reference matches an `accept` list (`.pdf`, `application/pdf`, `image/*`). */
function matchesAccept(file: { name: string; type: string }, accept: string[]): boolean {
  const name = file.name.toLowerCase();
  const type = file.type.toLowerCase();
  return accept.some((raw) => {
    const entry = raw.trim().toLowerCase();
    if (!entry) return false;
    if (entry.startsWith(".")) return name.endsWith(entry);
    if (entry.endsWith("/*")) return type.startsWith(entry.slice(0, -1));
    return type === entry;
  });
}

/**
 * Field helpers that return ordinary Zod schemas (so `.parse()` still works locally) carrying
 * TryForm metadata for `zodToTryFormSchema`.
 */
export const tfField = {
  /** Multi-line text. Defaults to `z.string()`. */
  textarea<T extends ZodSchemaLike = z.ZodString>(schema?: T): T {
    return withMeta((schema ?? z.string()) as T, { type: "textarea" });
  },

  /** Phone number input. Defaults to `z.string()`. */
  phone<T extends ZodSchemaLike = z.ZodString>(schema?: T): T {
    return withMeta((schema ?? z.string()) as T, { type: "phone" });
  },

  /** Single choice shown as radio buttons. Options may be `{ value, label }`. */
  radio<const V extends string>(options: readonly ChoiceOption<V>[]): z.ZodType<V> {
    const { values, rendered } = splitOptions(options, "radio");
    return withMeta(enumOf(values), { type: "radio", options: rendered });
  },

  /** Single choice shown as a dropdown, with optional display labels. */
  select<const V extends string>(options: readonly ChoiceOption<V>[]): z.ZodType<V> {
    const { values, rendered } = splitOptions(options, "select");
    return withMeta(enumOf(values), { type: "select", options: rendered });
  },

  /** Multiple choice with optional display labels and choice limits. */
  checkboxes<const V extends string>(
    options: readonly ChoiceOption<V>[],
    limits: { min?: number; max?: number } = {}
  ): z.ZodType<V[]> {
    const { values, rendered } = splitOptions(options, "checkboxes");
    let schema = z.array(enumOf(values));
    if (limits.min !== undefined) schema = schema.min(limits.min);
    if (limits.max !== undefined) schema = schema.max(limits.max);
    return withMeta(schema as unknown as z.ZodType<V[]>, { type: "checkboxes", options: rendered });
  },

  /** A rating scale from `min` to `max` (integers). */
  scale(options: { min: number; max: number; minLabel?: string; maxLabel?: string }): z.ZodNumber {
    const { min, max } = options ?? ({} as { min: number; max: number });
    if (!Number.isInteger(min) || !Number.isInteger(max) || min >= max) {
      throw new TypeError("tfField.scale needs integer min < max");
    }
    return withMeta(z.number().int().min(min).max(max), {
      type: "scale",
      scaleMin: min,
      scaleMax: max,
      scaleMinLabel: options.minLabel,
      scaleMaxLabel: options.maxLabel,
    });
  },

  /**
   * A file upload, validated locally as a TryForm file reference (what `tf.uploads.uploadFile`
   * returns). `accept` and `maxSizeMb` are checked by `.parse()` only: TryForm applies the form's
   * own Allowed Types and Max File Size, set per form in the dashboard.
   */
  file(options: { accept?: string[]; maxSizeMb?: number } = {}): z.ZodType<TryFormFileReference> {
    const { accept, maxSizeMb } = options;
    if (maxSizeMb !== undefined && (!Number.isFinite(maxSizeMb) || maxSizeMb <= 0)) {
      throw new TypeError("tfField.file maxSizeMb must be a positive number");
    }
    const reference = z
      .object({
        _type: z.literal("file"),
        key: z.string().min(1),
        name: z.string(),
        size: z.number().int().nonnegative(),
        type: z.string(),
      })
      .refine((file) => maxSizeMb === undefined || file.size <= maxSizeMb * 1024 * 1024, {
        message: `File must be ${maxSizeMb} MB or smaller`,
      })
      .refine((file) => !accept || accept.length === 0 || matchesAccept(file, accept), {
        message: `File type must be one of: ${(accept ?? []).join(", ")}`,
      });
    return withMeta(reference as unknown as z.ZodType<TryFormFileReference>, {
      type: "file",
      ...(accept ? { accept: [...accept] } : {}),
      ...(maxSizeMb !== undefined ? { maxSizeMb } : {}),
    });
  },

  /**
   * A field respondents never see. Its value comes from `defaultValue` or, on the hosted form,
   * the URL query (`?<prefillParam>=`, default the Field Key). Optional in `.parse()`.
   */
  hidden(options: { defaultValue?: string; prefillParam?: string; allowUrlPrefill?: boolean } = {}): z.ZodOptional<z.ZodString> {
    if (options.defaultValue !== undefined && options.defaultValue.length > MAX_HIDDEN_DEFAULT_LENGTH) {
      throw new TypeError(`tfField.hidden defaultValue is limited to ${MAX_HIDDEN_DEFAULT_LENGTH} characters`);
    }
    return withMeta(z.string().max(MAX_HIDDEN_DEFAULT_LENGTH).optional(), {
      type: "hidden",
      defaultValue: options.defaultValue,
      prefillParam: options.prefillParam,
      allowUrlPrefill: options.allowUrlPrefill,
    }) as unknown as z.ZodOptional<z.ZodString>;
  },

  /**
   * Shows the field only when the rules match (`all` by default, or `any`). Rules read Field Keys
   * of earlier fields.
   */
  withConditions<T extends ZodSchemaLike>(schema: T, conditions: FieldCondition[], combinator?: ConditionMatchMode): T {
    if (!Array.isArray(conditions) || conditions.length === 0) {
      throw new TypeError("tfField.withConditions needs at least one condition");
    }
    if (combinator !== undefined && combinator !== "all" && combinator !== "any") {
      throw new TypeError('tfField.withConditions combinator must be "all" or "any"');
    }
    return withMeta(schema, { conditions: conditions.map((c) => ({ ...c })), conditionMatch: combinator });
  },

  /** Sets display metadata (label, help text, placeholder, URL prefill) on any field. */
  meta<T extends ZodSchemaLike>(
    schema: T,
    meta: Pick<TryFormFieldMeta, "label" | "description" | "placeholder" | "prefillParam" | "allowUrlPrefill">
  ): T {
    return withMeta(schema, meta);
  },
} as const;
