import { Selection } from "@molcrafts/molvis-core/molrs";
import { normalizeElement, PeriodicTable } from "../system/elements";

/**
 * Declared modifier parameters. One schema drives project save/load, RPC
 * `pipeline.set_params`, and the generated property panel, so a parameter
 * a panel can show is one a project keeps and an agent can set — checked
 * the same way everywhere.
 */

interface ParamCommon {
  /** Short UI label. */
  readonly label: string;
  /** One sentence for tooltips and RPC introspection. */
  readonly description?: string;
  /**
   * A command caller must give it; its `default` is never used. Modifier
   * fields are never required: a patch sets only what it names.
   */
  readonly required?: boolean;
}

export interface NumberParam extends ParamCommon {
  readonly kind: "number";
  readonly default: number | null;
  /** `null` is allowed ("none"). */
  readonly nullable?: boolean;
  readonly min?: number;
  readonly max?: number;
  /** `min` itself is refused (a cutoff must be > 0). */
  readonly minExclusive?: boolean;
  readonly integer?: boolean;
  readonly step?: number;
  readonly unit?: string;
}

export interface BooleanParam extends ParamCommon {
  readonly kind: "boolean";
  readonly default: boolean;
}

export interface EnumParam extends ParamCommon {
  readonly kind: "enum";
  readonly options: readonly string[];
  readonly default: string;
}

export interface StringParam extends ParamCommon {
  readonly kind: "string";
  readonly default: string | null;
  /** `null` is allowed ("none"). */
  readonly nullable?: boolean;
  readonly multiline?: boolean;
}

/** A molrs selection-language expression; checked by parsing it. */
export interface ExpressionParam extends ParamCommon {
  readonly kind: "expression";
  readonly default: string;
}

/** A chemical element symbol, normalised (`zr` → `Zr`). */
export interface ElementParam extends ParamCommon {
  readonly kind: "element";
  readonly default: string | null;
  /** `null` is allowed ("none"). */
  readonly nullable?: boolean;
}

/** `#RRGGBB`; `null` allowed when `nullable` (theme default). */
export interface ColorParam extends ParamCommon {
  readonly kind: "color";
  readonly default: string | null;
  readonly nullable?: boolean;
}

export interface Vector3Param extends ParamCommon {
  readonly kind: "vector3";
  readonly default: readonly [number, number, number];
  /** Bounds on every component (an RGB triple is 0..1). */
  readonly min?: number;
  readonly max?: number;
}

export interface ListParam extends ParamCommon {
  readonly kind: "list";
  readonly item: ParamSpec;
  readonly default: readonly unknown[];
}

/**
 * Any JSON value, read by the command that takes it — a wire frame, an
 * overlay patch. `format` names what it is for introspection.
 */
export interface JsonParam extends ParamCommon {
  readonly kind: "json";
  readonly default: unknown;
  readonly format?: string;
}

/** A nested group of fields; a patch replaces only the fields it names. */
export interface RecordParam extends ParamCommon {
  readonly kind: "record";
  readonly fields: ParamFields;
}

export type ParamSpec =
  | NumberParam
  | BooleanParam
  | EnumParam
  | StringParam
  | ExpressionParam
  | ElementParam
  | ColorParam
  | Vector3Param
  | ListParam
  | RecordParam
  | JsonParam;

export type ParamFields = Readonly<Record<string, ParamSpec>>;
export type ParamValues = Record<string, unknown>;

/** What a modifier hands downstream, besides the frame it returns. */
export type DataKind =
  | "selection"
  | "atom-property"
  | "bond-property"
  | "global"
  | "table"
  | "grid"
  | "volume"
  | "surface"
  | "polyhedra"
  | "drawing";

/**
 * What a modifier reads and writes. Columns are `block.column`
 * (`atoms.x`), `block.*` for every column of a block, or `block` for the
 * block itself (rows added or dropped).
 */
export interface ModifierIO {
  readonly reads: readonly string[];
  readonly writes: readonly string[];
  readonly produces: readonly DataKind[];
}

/**
 * Upgrades a saved parameter record by one schema version. Returns a new
 * record; the next migration, then {@link sanitizeParams}, read it.
 */
export type ParamMigration = (
  saved: Readonly<Record<string, unknown>>,
) => Record<string, unknown>;

export interface ModifierSchema {
  readonly params: ParamFields;
  readonly io: ModifierIO;
  /**
   * How records saved by earlier versions of these parameters upgrade:
   * entry `i` takes version `i + 1` to `i + 2`. Append one whenever a field
   * is renamed, re-scaled or re-shaped; never edit or remove one.
   */
  readonly migrations?: readonly ParamMigration[];
}

/** The version a record saved now carries: one more than the migrations. */
export function schemaVersion(schema: ModifierSchema): number {
  return 1 + (schema.migrations?.length ?? 0);
}

/**
 * A record saved at `version`, upgraded to the current schema. A record
 * from a newer schema cannot be downgraded: it is returned as is with a
 * problem, for the lenient restore to keep what still fits.
 */
export function migrateParams(
  schema: ModifierSchema,
  saved: Readonly<Record<string, unknown>>,
  version: number,
): { params: Record<string, unknown>; problems: string[] } {
  if (!Number.isInteger(version) || version < 1) {
    throw new Error(`parameter version must be an integer ≥ 1, got ${version}`);
  }
  const current = schemaVersion(schema);
  if (version > current) {
    return {
      params: { ...saved },
      problems: [
        `parameters: saved at version ${version}, newer than ${current}; fields that no longer fit keep their defaults`,
      ],
    };
  }
  let params: Record<string, unknown> = { ...saved };
  for (const migrate of schema.migrations?.slice(version - 1) ?? []) {
    params = migrate(params);
  }
  return { params, problems: [] };
}

/** Thrown when a patch breaks the schema; lists every problem at once. */
export class ParamError extends Error {
  constructor(readonly problems: readonly string[]) {
    super(problems.join("; "));
    this.name = "ParamError";
  }
}

const COLOR = /^#[0-9a-fA-F]{6}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The value `spec` starts at; fresh arrays and records every call. */
export function defaultOf(spec: ParamSpec): unknown {
  switch (spec.kind) {
    case "vector3":
      return [...spec.default];
    case "list":
      return structuredClone([...spec.default]);
    case "record":
      return defaultParams(spec.fields);
    case "json":
      return structuredClone(spec.default);
    default:
      return spec.default;
  }
}

/** Every field at its default. */
export function defaultParams(fields: ParamFields): ParamValues {
  const values: ParamValues = {};
  for (const [key, spec] of Object.entries(fields)) {
    values[key] = defaultOf(spec);
  }
  return values;
}

/**
 * `value` checked against `spec` and normalised; problems are pushed onto
 * `problems` as `path: reason`. `current` is what a record merges onto.
 */
function parseValue(
  spec: ParamSpec,
  value: unknown,
  current: unknown,
  path: string,
  problems: string[],
): unknown {
  const fail = (reason: string) => {
    problems.push(`${path}: ${reason}, got ${JSON.stringify(value)}`);
    return undefined;
  };
  const orNull = "nullable" in spec && spec.nullable ? " or null" : "";
  switch (spec.kind) {
    case "number": {
      if (value === null && spec.nullable) return null;
      if (typeof value !== "number" || !Number.isFinite(value)) {
        return fail(`must be a finite number${orNull}`);
      }
      if (spec.integer && !Number.isInteger(value)) {
        return fail("must be an integer");
      }
      if (spec.min !== undefined) {
        if (spec.minExclusive ? value <= spec.min : value < spec.min) {
          return fail(`must be ${spec.minExclusive ? ">" : ">="} ${spec.min}`);
        }
      }
      if (spec.max !== undefined && value > spec.max) {
        return fail(`must be <= ${spec.max}`);
      }
      return value;
    }
    case "boolean":
      return typeof value === "boolean" ? value : fail("must be true or false");
    case "enum":
      return typeof value === "string" && spec.options.includes(value)
        ? value
        : fail(`must be one of ${spec.options.join(", ")}`);
    case "string":
      if (value === null && spec.nullable) return null;
      return typeof value === "string"
        ? value
        : fail(`must be a string${orNull}`);
    case "expression": {
      if (typeof value !== "string") return fail("must be a string");
      if (value.trim() === "") return value;
      try {
        new Selection(value).free();
      } catch (error) {
        return fail((error as Error).message);
      }
      return value;
    }
    case "element": {
      if (value === null && spec.nullable) return null;
      if (typeof value !== "string") {
        return fail(`must be an element symbol${orNull}`);
      }
      const symbol = normalizeElement(value);
      return PeriodicTable[symbol]
        ? symbol
        : fail(`must be an element symbol${orNull}`);
    }
    case "color":
      if (value === null && spec.nullable) return null;
      return typeof value === "string" && COLOR.test(value)
        ? value
        : fail(`must be #RRGGBB${orNull}`);
    case "vector3": {
      const ok =
        Array.isArray(value) &&
        value.length === 3 &&
        value.every((v) => typeof v === "number" && Number.isFinite(v));
      if (!ok) return fail("must be three finite numbers");
      const [lo, hi] = [spec.min ?? -Infinity, spec.max ?? Infinity];
      if (value.some((v: number) => v < lo || v > hi)) {
        return fail(
          `components must lie in [${spec.min ?? "-∞"}, ${spec.max ?? "∞"}]`,
        );
      }
      return [value[0], value[1], value[2]];
    }
    case "list": {
      if (!Array.isArray(value)) return fail("must be a list");
      const before = problems.length;
      const items = value.map((item, i) =>
        parseValue(
          spec.item,
          item,
          defaultOf(spec.item),
          `${path}[${i}]`,
          problems,
        ),
      );
      return problems.length === before ? items : undefined;
    }
    case "record": {
      if (!isRecord(value)) return fail("must be an object");
      const base = isRecord(current) ? current : defaultParams(spec.fields);
      return parseFields(spec.fields, value, base, path, problems);
    }
    case "json":
      return value;
  }
}

function parseFields(
  fields: ParamFields,
  patch: Record<string, unknown>,
  current: Record<string, unknown>,
  prefix: string,
  problems: string[],
): ParamValues {
  const next: ParamValues = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    const path = prefix ? `${prefix}.${key}` : key;
    const spec = fields[key];
    if (!spec) {
      problems.push(`${path}: unknown parameter`);
      continue;
    }
    next[key] = parseValue(spec, value, current[key], path, problems);
  }
  return next;
}

/**
 * `current` with `patch` applied, every patched field checked. Throws a
 * {@link ParamError} naming every problem; nothing is applied then.
 */
export function validateParams(
  fields: ParamFields,
  patch: unknown,
  current: ParamValues,
): ParamValues {
  if (!isRecord(patch)) {
    throw new ParamError([
      `parameters must be an object, got ${JSON.stringify(patch)}`,
    ]);
  }
  const problems: string[] = [];
  const next = parseFields(fields, patch, current, "", problems);
  if (problems.length > 0) throw new ParamError(problems);
  return next;
}

/**
 * A saved record applied leniently: each field that breaks the schema (an
 * older project, a hand edit) keeps its current value and is reported in
 * `dropped`, instead of refusing the whole document.
 */
export function sanitizeParams(
  fields: ParamFields,
  saved: unknown,
  current: ParamValues,
): { values: ParamValues; dropped: string[] } {
  if (!isRecord(saved)) {
    return {
      values: current,
      dropped: saved === undefined ? [] : ["(not an object)"],
    };
  }
  const values: ParamValues = { ...current };
  const dropped: string[] = [];
  for (const [key, value] of Object.entries(saved)) {
    const problems: string[] = [];
    const next = parseFields(fields, { [key]: value }, current, "", problems);
    if (problems.length > 0) dropped.push(...problems);
    else values[key] = next[key];
  }
  return { values, dropped };
}

/**
 * Every field of a call checked, defaults filled for the ones left out.
 * Throws a {@link ParamError} naming every problem, a missing `required`
 * field among them.
 */
export function validateCall(fields: ParamFields, call: unknown): ParamValues {
  const given = call === undefined || call === null ? {} : call;
  const problems: string[] = [];
  if (isRecord(given)) {
    for (const [key, spec] of Object.entries(fields)) {
      if (spec.required && !(key in given)) problems.push(`${key}: required`);
    }
  }
  try {
    const values = validateParams(fields, given, defaultParams(fields));
    if (problems.length > 0) throw new ParamError(problems);
    return values;
  } catch (error) {
    if (error instanceof ParamError) {
      throw new ParamError([...problems, ...error.problems]);
    }
    throw error;
  }
}

/** JSON Schema (draft 2020-12) of an object holding `fields`. */
export function toJsonSchema(fields: ParamFields): Record<string, unknown> {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];
  for (const [key, spec] of Object.entries(fields)) {
    properties[key] = fieldSchema(spec);
    if (spec.required) required.push(key);
  }
  return {
    type: "object",
    properties,
    ...(required.length > 0 ? { required } : {}),
    additionalProperties: false,
  };
}

function fieldSchema(spec: ParamSpec): Record<string, unknown> {
  const out: Record<string, unknown> = {
    ...valueSchema(spec),
    title: spec.label,
  };
  if (spec.description) out.description = spec.description;
  if (!spec.required && spec.kind !== "record") {
    const value = defaultOf(spec);
    if (value !== undefined) out.default = value;
  }
  return out;
}

function valueSchema(spec: ParamSpec): Record<string, unknown> {
  const nullable = (type: string) =>
    "nullable" in spec && spec.nullable ? [type, "null"] : type;
  switch (spec.kind) {
    case "number":
      return {
        type: nullable(spec.integer ? "integer" : "number"),
        ...(spec.min !== undefined
          ? spec.minExclusive
            ? { exclusiveMinimum: spec.min }
            : { minimum: spec.min }
          : {}),
        ...(spec.max !== undefined ? { maximum: spec.max } : {}),
        ...(spec.unit ? { "x-unit": spec.unit } : {}),
      };
    case "boolean":
      return { type: "boolean" };
    case "enum":
      return { type: "string", enum: [...spec.options] };
    case "string":
      return { type: nullable("string") };
    case "expression":
      return { type: "string", format: "molrs-selection" };
    case "element":
      return { type: nullable("string"), format: "element" };
    case "color":
      return { type: nullable("string"), pattern: COLOR.source };
    case "vector3":
      return {
        type: "array",
        items: {
          type: "number",
          ...(spec.min !== undefined ? { minimum: spec.min } : {}),
          ...(spec.max !== undefined ? { maximum: spec.max } : {}),
        },
        minItems: 3,
        maxItems: 3,
      };
    case "list":
      return { type: "array", items: valueSchema(spec.item) };
    case "record":
      return toJsonSchema(spec.fields);
    case "json":
      return spec.format ? { format: spec.format } : {};
  }
}
