import { isMolecularPath } from "./molecularMatch";

/** Explicit choices can use the format picker. Only infer a recognized file. */
export function resolveActiveUri<T extends { fsPath: string }>(
  explicit?: T,
  active?: T,
): T | undefined {
  if (explicit) return explicit;
  return active && isMolecularPath(active.fsPath) ? active : undefined;
}
