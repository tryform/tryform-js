/**
 * TryForm form schema (v2) types, mirroring `FormSchemaV2` in TryForm's core package and the
 * `FormDefinition` / `FormStep` / `FormField` / `FieldCondition` components of the v1 OpenAPI spec.
 */

/** Field types the form engine understands. `heading` is display-only; `hidden` is never shown. */
export type FormFieldType =
  | "text"
  | "textarea"
  | "email"
  | "phone"
  | "url"
  | "number"
  | "date"
  | "radio"
  | "checkboxes"
  | "checkbox"
  | "select"
  | "scale"
  | "file"
  | "heading"
  | "hidden";

export type FormDirection = "auto" | "ltr" | "rtl";
/** `stepped`: one step at a time. `classic`: every visible step on one page. */
export type FormLayoutMode = "stepped" | "classic";
export type FormCoverStyle = "none" | "soft-tint" | "editorial-grid" | "warm-paper";

/** Comparison operators for conditional-logic rules. */
export type FieldConditionOperator =
  | "equals"
  | "not_equals"
  | "contains"
  | "not_empty"
  | "empty"
  | "gt"
  | "lt";

/** `all` (default): every rule must match. `any`: one matching rule is enough. */
export type ConditionMatchMode = "all" | "any";

/** A conditional-logic rule reading an earlier field's answer. */
export interface FieldCondition {
  /** Field Key (`name`) of an earlier field. */
  field: string;
  operator: FieldConditionOperator;
  /** Compared value. Omit for `empty` / `not_empty`. */
  value?: string | number | boolean | string[];
}

export interface FormFieldValidation {
  min?: number;
  max?: number;
  minChoices?: number;
  maxChoices?: number;
  regex?: string;
}

export interface FormField {
  /** Stable field id. */
  id: string;
  /** Field Key: answers are submitted under this name. `[a-z0-9_]`, unique across the form. */
  name: string;
  type: FormFieldType;
  label: string;
  description?: string;
  placeholder?: string;
  required?: boolean;
  /** Choices for `radio`, `checkboxes` and `select`. `value|Label` sets a separate submitted value. */
  options?: string[];
  maxLength?: number;
  scaleMin?: number;
  scaleMax?: number;
  scaleMinLabel?: string;
  scaleMaxLabel?: string;
  validation?: FormFieldValidation;
  /** Show the field only when these rules match. */
  conditions?: FieldCondition[];
  conditionMatch?: ConditionMatchMode;
  /** `hidden` fields only: value submitted when no URL prefill supplies one (max 500 characters). */
  defaultValue?: string;
  /** Query parameter that prefills the field on the hosted form. Defaults to the Field Key. */
  prefillParam?: string;
  /** Whether the hosted form may prefill this field from the URL. Default `true`; never for `file`. */
  allowUrlPrefill?: boolean;
}

export interface FormStep {
  id: string;
  title: string;
  description?: string;
  fields: FormField[];
  /** Show the step only when these rules match. Never allowed on the first step. */
  conditions?: FieldCondition[];
  conditionMatch?: ConditionMatchMode;
}

export interface FormTheme {
  /** Hex colour, e.g. `#4F46E5`. */
  accentColor: string;
  coverStyle: FormCoverStyle;
}

export interface FormSettings {
  autoSaveDraft?: boolean;
  thankYouTitle?: string;
  thankYouMessage?: string;
  orgDisplayName?: string;
  orgMonogram?: string;
  /**
   * Validate every `POST /f/:formId` submission against this schema on the server: answers of
   * hidden fields and skipped steps are pruned, invalid payloads get `422 validation_failed`.
   * Default `false`.
   */
  strictValidation?: boolean;
  /** Record `utm_*` attribution parameters into the submission's `meta.utm`. Default `true`. */
  captureUtm?: boolean;
}

/** A complete, normalised TryForm form schema (v2). */
export interface FormSchemaV2 {
  version: 2;
  title: string;
  description?: string;
  layout: FormLayoutMode;
  direction: FormDirection;
  theme: FormTheme;
  steps: FormStep[];
  settings?: FormSettings;
}

/**
 * What the REST API accepts as `fields_schema`: any subset of `FormSchemaV2`. The server
 * normalises it (a legacy flat `fields` list becomes one step; invalid values fall back to defaults).
 */
export type FormSchemaInput = Partial<Omit<FormSchemaV2, "theme" | "settings">> & {
  theme?: Partial<FormTheme>;
  settings?: FormSettings;
  /** Legacy input only: a flat field list, normalised into a single step. */
  fields?: Partial<FormField>[];
  [key: string]: unknown;
};
