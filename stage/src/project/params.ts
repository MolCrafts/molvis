/**
 * Opt-in persistence for modifier parameters.
 *
 * Project save, backend state-sync, and RPC all rebuild modifiers from the
 * registry with **default** parameters, so anything a modifier does not
 * declare here comes back as new. That is survivable for a modifier whose
 * defaults are its normal state and unacceptable for one whose whole identity
 * is a choice — a `Molecular surface` set to SES must not reload as vdW.
 *
 * Declaring the pair here rather than adding another `instanceof` branch to
 * {@link ./serialize} keeps the serialiser ignorant of which modifiers happen
 * to care.
 */

export type ProjectParams = Record<string, unknown>;

export interface ProjectParamsCarrier {
  /** Registry name when the displayed name depends on the instance. */
  readonly projectType?: string;
  /** Values to persist. Must round-trip through {@link fromProjectParams}. */
  toProjectParams(): ProjectParams;
  /**
   * Restore from a persisted record. The input is untrusted — it comes off
   * disk and may have been written by an older version — so every field must
   * be validated, and anything unrecognised left at its default.
   */
  fromProjectParams(params: ProjectParams): void;
}

export function carriesProjectParams(
  entry: unknown,
): entry is ProjectParamsCarrier {
  const candidate = entry as Partial<ProjectParamsCarrier> | null;
  return (
    typeof candidate?.toProjectParams === "function" &&
    typeof candidate?.fromProjectParams === "function"
  );
}

/** Read a finite number, or fall back. Guards against `null` and strings. */
export function readNumber(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Accept a whole vector or matrix of the expected size, never a partial one. */
export function readNumberTuple<T extends number[]>(
  value: unknown,
  fallback: T,
): T {
  if (!Array.isArray(value) || value.length !== fallback.length)
    return fallback;
  const copy = [...value];
  return copy.every(Number.isFinite) ? (copy as T) : fallback;
}

/** Only an explicit null requests automatic selection. */
export function readAutoNumber(
  value: unknown,
  fallback: number | null,
): number | null {
  return value === null || (typeof value === "number" && Number.isFinite(value))
    ? value
    : fallback;
}

export function readBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}

export function readString(value: unknown, fallback: string): string {
  return typeof value === "string" ? value : fallback;
}

export function readHexColor(value: unknown, fallback: string): string {
  return typeof value === "string" && /^#[0-9a-fA-F]{6}$/.test(value)
    ? value
    : fallback;
}

/** Read one of a fixed set of strings, or fall back. */
export function readEnum<T extends string>(
  value: unknown,
  allowed: readonly T[],
  fallback: T,
): T {
  return typeof value === "string" &&
    (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}
