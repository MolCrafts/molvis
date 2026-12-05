import { Formula, type Frame, Selection } from "@molcrafts/molvis-core/molrs";

/**
 * Atom selection and per-atom formulas in the molrs selection language
 * (`name CA`, `within 5 of (res_name LIG)`, `sqrt(x^2 + y^2)`): parsing and
 * evaluation are molrs's, so an expression selects the same atoms here as in
 * Python. This module owns the WASM objects' lifetime and turns a refusal
 * into an {@link ExpressionError}.
 */

/**
 * An expression molrs refused, while parsing or on the frame it was
 * evaluated over. `start` / `end` locate the offending text in
 * `expression`. Evaluation never degrades to a silent empty selection.
 */
export class ExpressionError extends Error {
  constructor(
    readonly expression: string,
    message: string,
    readonly start: number,
    readonly end: number,
  ) {
    super(message);
    this.name = "ExpressionError";
  }
}

/** Masks an expression's `$name` reads: one 0/1 flag per atom, by name. */
export type NamedMasks = Record<string, Uint8Array>;

/** Rethrow molrs' `SelectError` as an {@link ExpressionError}. */
function refused(expression: string, error: unknown): never {
  if (error instanceof Error && error.name === "SelectError") {
    const { start, end } = error as Error & { start: number; end: number };
    throw new ExpressionError(
      expression,
      `Expression "${expression}": ${error.message}`,
      start,
      end,
    );
  }
  throw error;
}

function parse<T>(expression: string, build: (text: string) => T): T {
  try {
    return build(expression);
  } catch (error) {
    refused(expression, error);
  }
}

/** Parse `expression`, run `use` on it, free it; refusals rethrown. */
function withSelection<T>(
  expression: string,
  use: (selection: Selection) => T,
): T {
  const selection = parse(expression, (text) => new Selection(text));
  try {
    return use(selection);
  } catch (error) {
    refused(expression, error);
  } finally {
    selection.free();
  }
}

/**
 * One 0/1 flag per row of `frame`'s `atoms` block: the atoms `expression`
 * selects. `named` supplies the masks `$name` refers to.
 *
 * @throws ExpressionError when the expression does not parse or cannot be
 * evaluated on `frame` (an unknown column, a type mismatch).
 */
export function selectAtoms(
  frame: Frame,
  expression: string,
  named?: NamedMasks,
): Uint8Array {
  return withSelection(expression, (s) => s.mask(frame, named));
}

/**
 * The rows of `frame`'s `atoms` block `expression` selects, ascending.
 *
 * @throws ExpressionError as {@link selectAtoms}.
 */
export function selectAtomRows(
  frame: Frame,
  expression: string,
  named?: NamedMasks,
): Uint32Array {
  return withSelection(expression, (s) => s.indices(frame, named));
}

/**
 * One value per row of `frame`'s `atoms` block; a condition counts 1 where
 * it holds, a null cell yields NaN.
 *
 * @throws ExpressionError when the formula does not parse or cannot be
 * evaluated on `frame`.
 */
export function computeFormula(frame: Frame, expression: string): Float64Array {
  const formula = parse(expression, (text) => new Formula(text));
  try {
    return formula.values(frame);
  } catch (error) {
    refused(expression, error);
  } finally {
    formula.free();
  }
}

/** The pipeline's named selections as `$name` masks. */
export function namedMasks(
  selections: ReadonlyMap<string, { flags(): Uint8Array }>,
): NamedMasks {
  const named: NamedMasks = {};
  for (const [name, mask] of selections) named[name] = mask.flags();
  return named;
}
