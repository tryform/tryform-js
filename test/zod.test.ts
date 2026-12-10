import { describe, expect, it } from "vitest";
import { z } from "zod";
import { z as z3 } from "zod/v3";
import {
  TryFormSchemaError,
  getTryFormFieldMeta,
  tfField,
  zodFieldToTryFormField,
  zodToTryFormSchema,
  type FormField,
  type FormSchemaV2,
} from "../src/zod";
import { assertFormSchemaV2 } from "./form-schema-v2";

const field = (schema: FormSchemaV2, name: string): FormField => {
  for (const step of schema.steps) for (const f of step.fields) if (f.name === name) return f;
  throw new Error(`no field ${name}`);
};

describe("single-step classic conversion", () => {
  const contact = z.object({
    full_name: z.string().min(1).max(120).describe("Your name"),
    email: z.string().email(),
    website: z.string().url().optional(),
    age: z.number().int().min(18).max(120),
    budget: z.coerce.number().min(0),
    start_date: z.date(),
    callback_date: z.coerce.date().optional(),
    iso_day: z.string().date(),
    plan: z.enum(["starter", "pro", "growth"]),
    interests: z.array(z.enum(["design", "code", "ops"])).min(1).max(2),
    newsletter: z.boolean(),
    terms: z.literal(true),
    referral: z.string().default("direct"),
    middle_name: z.string().nullable(),
    code: z.string().regex(/^[A-Z]{3}-\d{3}$/),
  });

  const schema = zodToTryFormSchema({ title: "Contact us", description: "We reply fast", schema: contact });

  it("produces a classic FormSchemaV2 with one step", () => {
    assertFormSchemaV2(schema);
    expect(schema).toMatchObject({
      version: 2,
      title: "Contact us",
      description: "We reply fast",
      layout: "classic",
      direction: "auto",
      theme: { accentColor: "#4F46E5", coverStyle: "none" },
    });
    expect(schema.steps).toHaveLength(1);
    expect(schema.steps[0]).toMatchObject({ id: "step_1", title: "Section 1" });
    expect(schema.steps[0]!.fields.map((f) => f.name)).toEqual(Object.keys(contact.shape));
  });

  it("maps every supported Zod type", () => {
    expect(field(schema, "full_name")).toEqual({
      id: "full_name",
      name: "full_name",
      type: "text",
      label: "Your name",
      required: true,
      maxLength: 120,
    });
    expect(field(schema, "email")).toMatchObject({ type: "email", label: "Email", required: true });
    expect(field(schema, "website")).toMatchObject({ type: "url", required: false });
    expect(field(schema, "age")).toMatchObject({ type: "number", validation: { min: 18, max: 120 } });
    expect(field(schema, "budget")).toMatchObject({ type: "number", validation: { min: 0 }, required: true });
    expect(field(schema, "start_date")).toMatchObject({ type: "date", label: "Start Date", required: true });
    expect(field(schema, "callback_date")).toMatchObject({ type: "date", required: false });
    expect(field(schema, "iso_day")).toMatchObject({ type: "date" });
    expect(field(schema, "plan")).toMatchObject({ type: "select", options: ["starter", "pro", "growth"] });
    expect(field(schema, "interests")).toMatchObject({
      type: "checkboxes",
      options: ["design", "code", "ops"],
      validation: { minChoices: 1, maxChoices: 2 },
    });
    expect(field(schema, "newsletter")).toMatchObject({ type: "checkbox", required: false });
    expect(field(schema, "terms")).toMatchObject({ type: "checkbox", required: true });
    expect(field(schema, "referral")).toMatchObject({ type: "text", required: false });
    expect(field(schema, "middle_name")).toMatchObject({ type: "text", required: false });
    expect(field(schema, "code")).toMatchObject({ type: "text", validation: { regex: "^[A-Z]{3}-\\d{3}$" } });
  });

  it("is plain JSON (no symbols or functions leak out)", () => {
    expect(JSON.parse(JSON.stringify(schema))).toEqual(schema);
  });
});

describe("tfField helpers", () => {
  const shape = z.object({
    message: tfField.textarea(z.string().max(2000)).describe("Message"),
    bio: tfField.textarea(),
    phone: tfField.phone(z.string().regex(/^\+?[0-9 ]+$/)).optional(),
    contact_method: tfField.radio([{ value: "email", label: "By email" }, "phone"]),
    country: tfField.select(["eg", { value: "gb", label: "United Kingdom" }]),
    topics: tfField.checkboxes(["a", "b", "c"], { min: 1, max: 2 }),
    rating: tfField.scale({ min: 1, max: 10, minLabel: "Poor", maxLabel: "Great" }),
    resume: tfField.file({ accept: [".pdf", "image/*"], maxSizeMb: 5 }),
    ref: tfField.hidden({ defaultValue: "organic", prefillParam: "ref", allowUrlPrefill: true }),
    nickname: tfField.meta(z.string().optional(), { label: "Nickname", placeholder: "Ace", description: "Optional" }),
  });

  const schema = zodToTryFormSchema({ title: "Helpers", schema: shape });

  it("converts each helper", () => {
    assertFormSchemaV2(schema);
    expect(field(schema, "message")).toMatchObject({ type: "textarea", label: "Message", maxLength: 2000, required: true });
    expect(field(schema, "bio")).toMatchObject({ type: "textarea", label: "Bio" });
    expect(field(schema, "phone")).toMatchObject({ type: "phone", required: false, validation: { regex: "^\\+?[0-9 ]+$" } });
    expect(field(schema, "contact_method")).toMatchObject({ type: "radio", options: ["email|By email", "phone"] });
    expect(field(schema, "country")).toMatchObject({ type: "select", options: ["eg", "gb|United Kingdom"] });
    expect(field(schema, "topics")).toMatchObject({
      type: "checkboxes",
      options: ["a", "b", "c"],
      validation: { minChoices: 1, maxChoices: 2 },
    });
    expect(field(schema, "rating")).toMatchObject({
      type: "scale",
      scaleMin: 1,
      scaleMax: 10,
      scaleMinLabel: "Poor",
      scaleMaxLabel: "Great",
      required: true,
    });
    expect(field(schema, "rating").validation).toBeUndefined();
    expect(field(schema, "resume")).toEqual({ id: "resume", name: "resume", type: "file", label: "Resume", required: true });
    expect(field(schema, "ref")).toEqual({
      id: "ref",
      name: "ref",
      type: "hidden",
      label: "Ref",
      defaultValue: "organic",
      prefillParam: "ref",
      allowUrlPrefill: true,
    });
    expect(field(schema, "nickname")).toMatchObject({
      label: "Nickname",
      placeholder: "Ace",
      description: "Optional",
      required: false,
    });
  });

  it("writes field keys in TryForm's canonical order (stored byte-for-byte)", () => {
    expect(Object.keys(field(schema, "nickname"))).toEqual(["id", "name", "type", "label", "description", "placeholder", "required"]);
    expect(Object.keys(field(schema, "ref"))).toEqual(["id", "name", "type", "label", "defaultValue", "prefillParam", "allowUrlPrefill"]);
  });

  it("helpers stay ordinary Zod schemas that .parse() locally", () => {
    const valid = {
      message: "Hi there",
      bio: "",
      contact_method: "email",
      country: "gb",
      topics: ["a"],
      rating: 7,
      resume: { _type: "file", key: "uploads/frm/2026/x-cv.pdf", name: "cv.pdf", size: 1024, type: "application/pdf" },
      ref: "partner",
    };
    expect(shape.parse(valid)).toMatchObject(valid);
    expect(shape.safeParse({ ...valid, contact_method: "fax" }).success).toBe(false);
    expect(shape.safeParse({ ...valid, rating: 11 }).success).toBe(false);
    expect(shape.safeParse({ ...valid, topics: ["a", "b", "c"] }).success).toBe(false);
    expect(shape.safeParse({ ...valid, ref: undefined }).success).toBe(true);
    expect(
      shape.safeParse({ ...valid, resume: { ...valid.resume, name: "evil.exe", type: "application/x-msdownload" } }).success
    ).toBe(false);
    expect(shape.safeParse({ ...valid, resume: { ...valid.resume, size: 6 * 1024 * 1024 } }).success).toBe(false);
    expect(shape.safeParse({ ...valid, resume: { ...valid.resume, name: "p.png", type: "image/png" } }).success).toBe(true);
  });

  it("metadata survives chaining and does not mutate the original schema", () => {
    const base = z.string();
    const textarea = tfField.textarea(base);
    expect(getTryFormFieldMeta(base)).toBeUndefined();
    expect(getTryFormFieldMeta(textarea.describe("x").max(5).optional())).toMatchObject({ type: "textarea" });
    expect(zodFieldToTryFormField("notes", textarea.describe("Notes").max(5).optional())).toMatchObject({
      type: "textarea",
      label: "Notes",
      maxLength: 5,
      required: false,
    });
  });

  it("validates helper arguments", () => {
    expect(() => tfField.radio([])).toThrow(TypeError);
    expect(() => tfField.radio(["a", "a"])).toThrow(TypeError);
    expect(() => tfField.scale({ min: 5, max: 1 })).toThrow(TypeError);
    expect(() => tfField.file({ maxSizeMb: 0 })).toThrow(TypeError);
    expect(() => tfField.hidden({ defaultValue: "x".repeat(501) })).toThrow(TypeError);
    expect(() => tfField.withConditions(z.string(), [])).toThrow(TypeError);
    expect(() => tfField.textarea({} as never)).toThrow(TypeError);
  });
});

describe("multi-step conditional conversion", () => {
  const input = {
    title: "Onboarding",
    layout: "stepped" as const,
    settings: { strictValidation: true, captureUtm: false },
    theme: { accentColor: "#0a0", coverStyle: "soft-tint" as const },
    steps: [
      {
        id: "about",
        title: "About you",
        description: "Basics first",
        schema: z.object({
          email: z.string().email(),
          role: tfField.radio(["developer", "designer", "other"]),
          role_other: tfField.withConditions(z.string().optional(), [{ field: "role", operator: "equals", value: "other" }]),
          source: tfField.hidden({ prefillParam: "src" }),
        }),
      },
      {
        id: "team",
        title: "Your team",
        conditions: [
          { field: "role", operator: "not_equals" as const, value: "other" },
          { field: "source", operator: "not_empty" as const },
        ],
        conditionCombinator: "any" as const,
        schema: z.object({
          team_size: z.number().min(1),
          tools: tfField.withConditions(
            z.array(z.enum(["github", "gitlab"])).optional(),
            [
              { field: "team_size", operator: "gt", value: 1 },
              { field: "role", operator: "contains", value: "dev" },
            ],
            "any"
          ),
        }),
      },
    ],
  };

  it("produces a stepped schema with field and step rules", () => {
    const schema = zodToTryFormSchema(input);
    assertFormSchemaV2(schema);
    expect(schema.layout).toBe("stepped");
    expect(schema.settings).toEqual({ strictValidation: true, captureUtm: false });
    expect(schema.theme).toEqual({ accentColor: "#00AA00", coverStyle: "soft-tint" });
    expect(schema.steps.map((s) => s.id)).toEqual(["about", "team"]);
    expect(schema.steps[0]).not.toHaveProperty("conditions");
    expect(schema.steps[0]!.description).toBe("Basics first");
    expect(schema.steps[1]).toMatchObject({
      conditions: [
        { field: "role", operator: "not_equals", value: "other" },
        { field: "source", operator: "not_empty" },
      ],
      conditionMatch: "any",
    });
    expect(field(schema, "role_other")).toMatchObject({
      required: false,
      conditions: [{ field: "role", operator: "equals", value: "other" }],
    });
    expect(field(schema, "role_other")).not.toHaveProperty("conditionMatch");
    expect(field(schema, "tools")).toMatchObject({ type: "checkboxes", conditionMatch: "any" });
    expect(field(schema, "source")).toMatchObject({ type: "hidden", prefillParam: "src" });
  });

  it("defaults to stepped for several steps and classic for one", () => {
    const { layout: _layout, ...rest } = input;
    expect(zodToTryFormSchema(rest).layout).toBe("stepped");
    expect(zodToTryFormSchema({ steps: [input.steps[0]!] }).layout).toBe("classic");
    expect(zodToTryFormSchema({ ...input, layout: "classic" }).layout).toBe("classic");
  });

  it("enforces the Step 1 invariant: the first step can't have conditions", () => {
    const steps = [{ ...input.steps[0]!, conditions: [{ field: "email", operator: "not_empty" as const }] }, input.steps[1]!];
    expect(() => zodToTryFormSchema({ ...input, steps })).toThrow(/first step/);
  });

  it("rejects rules that read later or unknown fields", () => {
    const forward = z.object({
      a: tfField.withConditions(z.string(), [{ field: "b", operator: "equals", value: "x" }]),
      b: z.string(),
    });
    expect(() => zodToTryFormSchema({ schema: forward })).toThrow(TryFormSchemaError);

    const steps = [input.steps[0]!, { ...input.steps[1]!, conditions: [{ field: "team_size", operator: "gt" as const, value: 1 }] }];
    expect(() => zodToTryFormSchema({ steps })).toThrow(/not an earlier field/);
  });

  it("rejects bad operators, missing values and bad combinators", () => {
    const bad = (conditions: unknown[], match?: unknown) =>
      zodToTryFormSchema({
        schema: z.object({
          a: z.string(),
          b: tfField.withConditions(z.string(), conditions as never, match as never),
        }),
      });
    expect(() => bad([{ field: "a", operator: "matches", value: "x" }])).toThrow(/unknown operator/);
    expect(() => bad([{ field: "a", operator: "equals" }])).toThrow(/needs a value/);
    expect(() => bad([{ field: "a", operator: "empty" }], "some")).toThrow(TypeError);
  });

  it("rejects duplicate keys and step ids", () => {
    const steps = [input.steps[0]!, { ...input.steps[1]!, schema: z.object({ email: z.string() }) }];
    expect(() => zodToTryFormSchema({ steps })).toThrow(/duplicate Field Key "email"/);
    expect(() => zodToTryFormSchema({ steps: [input.steps[0]!, { ...input.steps[1]!, id: "about" }] })).toThrow(/duplicate step id/);
  });
});

describe("validation of keys and types", () => {
  it.each(["firstName", "_private", "trailing_", "has-dash", "Email", ""])("rejects Field Key %j", (key) => {
    expect(() => zodToTryFormSchema({ schema: z.object({ [key]: z.string() }) })).toThrow(TryFormSchemaError);
  });

  it("rejects unsupported Zod types with a helpful message", () => {
    expect(() => zodToTryFormSchema({ schema: z.object({ nested: z.object({ a: z.string() }) }) })).toThrow(/unsupported Zod type/);
    expect(() => zodToTryFormSchema({ schema: z.object({ list: z.array(z.string()) }) })).toThrow(/arrays must hold an enum/);
  });

  it("requires schema or steps and a z.object", () => {
    expect(() => zodToTryFormSchema({} as never)).toThrow(TryFormSchemaError);
    expect(() => zodToTryFormSchema({ schema: z.string() as never })).toThrow(/z.object/);
    expect(() => zodToTryFormSchema({ steps: [] })).toThrow(/must not be empty/);
    expect(() => zodToTryFormSchema({ schema: z.object({}), theme: { accentColor: "red" } })).toThrow(/hex colour/);
  });

  it("supports pipes, transforms, unions of literals and native enums", () => {
    enum Size {
      Small = "s",
      Large = "l",
    }
    const schema = zodToTryFormSchema({
      schema: z.object({
        amount: z.string().transform(Number),
        size: z.nativeEnum(Size),
        tier: z.union([z.literal("free"), z.literal("paid")]),
        count: z.string().pipe(z.coerce.number()),
      }),
    });
    expect(field(schema, "amount").type).toBe("text");
    expect(field(schema, "size")).toMatchObject({ type: "select", options: ["s", "l"] });
    expect(field(schema, "tier")).toMatchObject({ type: "select", options: ["free", "paid"] });
    expect(field(schema, "count").type).toBe("text");
  });
});

describe("Zod 3 compatibility (zod/v3)", () => {
  const v3 = z3.object({
    name: z3.string().max(50).describe("Full name"),
    email: z3.string().email(),
    site: z3.string().url().optional(),
    age: z3.number().min(1).max(99),
    qty: z3.coerce.number(),
    born: z3.date(),
    plan: z3.enum(["a", "b"]),
    tags: z3.array(z3.enum(["x", "y"])).min(1),
    agree: z3.literal(true),
    opt_in: z3.boolean().default(false),
    message: tfField.textarea(z3.string().max(500)).optional(),
    phone: tfField.withConditions(tfField.phone(z3.string()), [{ field: "plan", operator: "equals", value: "b" }]),
    trimmed: z3.string().transform((s) => s.trim()),
  });

  it("converts Zod 3 schemas the same way", () => {
    const schema = zodToTryFormSchema({ title: "v3", schema: v3 });
    assertFormSchemaV2(schema);
    expect(field(schema, "name")).toMatchObject({ type: "text", label: "Full name", maxLength: 50 });
    expect(field(schema, "email").type).toBe("email");
    expect(field(schema, "site")).toMatchObject({ type: "url", required: false });
    expect(field(schema, "age")).toMatchObject({ type: "number", validation: { min: 1, max: 99 } });
    expect(field(schema, "qty").type).toBe("number");
    expect(field(schema, "born").type).toBe("date");
    expect(field(schema, "plan")).toMatchObject({ type: "select", options: ["a", "b"] });
    expect(field(schema, "tags")).toMatchObject({ type: "checkboxes", validation: { minChoices: 1 } });
    expect(field(schema, "agree")).toMatchObject({ type: "checkbox", required: true });
    expect(field(schema, "opt_in")).toMatchObject({ type: "checkbox", required: false });
    expect(field(schema, "message")).toMatchObject({ type: "textarea", maxLength: 500, required: false });
    expect(field(schema, "phone")).toMatchObject({
      type: "phone",
      required: true,
      conditions: [{ field: "plan", operator: "equals", value: "b" }],
    });
    expect(field(schema, "trimmed").type).toBe("text");
  });

  it("Zod 3 schemas wrapped by tfField still parse", () => {
    expect(
      v3.parse({
        name: "Ada",
        email: "ada@example.com",
        age: 30,
        qty: "2",
        born: new Date(0),
        plan: "b",
        tags: ["x"],
        agree: true,
        phone: "+44 1",
        trimmed: " hi ",
      })
    ).toMatchObject({ qty: 2, opt_in: false, trimmed: "hi" });
  });
});
