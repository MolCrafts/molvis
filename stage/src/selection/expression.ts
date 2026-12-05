import { AtomSpecies } from "@molcrafts/molvis-core";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import type { SceneIndex } from "../scene_index";

/**
 * Parses and evaluates boolean expressions for atom selection.
 */
type ExpressionEvaluator = (...args: unknown[]) => boolean;

/** Single-entry cache for compiled expression evaluators. */
let _cachedExpression: string | null = null;
let _cachedEvaluator: ExpressionEvaluator | null = null;

/**
 * A selection expression that does not compile, or that throws while being
 * evaluated. Evaluation never degrades to a silent empty selection.
 */
export class ExpressionError extends Error {
  constructor(
    readonly expression: string,
    message: string,
  ) {
    super(message);
    this.name = "ExpressionError";
  }
}

function causeText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function evaluateAt(
  evaluator: ExpressionEvaluator,
  expression: string,
  atomId: number,
  args: unknown[],
): boolean {
  try {
    return Boolean(evaluator(...args));
  } catch (error) {
    throw new ExpressionError(
      expression,
      `Expression "${expression}" failed on atom ${atomId}: ${causeText(error)}`,
    );
  }
}

// biome-ignore lint/complexity/noStaticOnlyClass: ExpressionSelector groups related static methods for selection evaluation
export class ExpressionSelector {
  /**
   * Select atoms based on a boolean expression from SceneIndex.
   * Returns logical atom ids; throws {@link ExpressionError} on failure.
   */
  static select(sceneIndex: SceneIndex, expression: string): number[] {
    const matchingAtomIds: number[] = [];
    const evaluator = ExpressionSelector.createEvaluator(expression);

    const atomSource = sceneIndex.metaRegistry.atoms;

    for (const atomId of atomSource.getAllIds()) {
      const meta = atomSource.getMeta(atomId);
      if (!meta) continue;

      const { x, y, z } = meta.position;
      const args = [{ ...meta }, x, y, z, meta.element, atomId, atomId];
      if (evaluateAt(evaluator, expression, atomId, args)) {
        matchingAtomIds.push(atomId);
      }
    }
    return matchingAtomIds;
  }

  /**
   * Select atoms based on a boolean expression from a Frame.
   * Returns atom indices; throws {@link ExpressionError} on failure. Columns
   * the frame lacks (coordinates, element) evaluate as `undefined`.
   */
  static selectFromFrame(frame: Frame, expression: string): number[] {
    const indices: number[] = [];
    const evaluator = ExpressionSelector.createEvaluator(expression);

    if (!frame.has("atoms")) return [];
    const atomsBlock = frame.get("atoms");

    const count = atomsBlock.nRows;
    const coords = viewAtomCoords(atomsBlock);
    const species = new AtomSpecies(atomsBlock);
    const elCol = species.has() ? species.symbols() : undefined;

    for (let i = 0; i < count; i++) {
      const x = coords?.x[i];
      const y = coords?.y[i];
      const z = coords?.z[i];
      const element = elCol?.[i];
      const atomProxy = { x, y, z, element, atomId: i };
      if (
        evaluateAt(evaluator, expression, i, [
          atomProxy,
          x,
          y,
          z,
          element,
          i,
          i,
        ])
      ) {
        indices.push(i);
      }
    }
    return indices;
  }

  /**
   * Compile an expression, throwing {@link ExpressionError} on syntax error.
   * Exposed so the pipeline's {@link ExpressionSelectionModifier} validates
   * through the *exact same* compile path used for evaluation.
   */
  static compile(expression: string): ExpressionEvaluator {
    return ExpressionSelector.createEvaluator(expression);
  }

  private static createEvaluator(expression: string): ExpressionEvaluator {
    if (_cachedExpression === expression && _cachedEvaluator) {
      return _cachedEvaluator;
    }
    try {
      const evaluator = new Function(
        "atom",
        "x",
        "y",
        "z",
        "element",
        "id",
        "index",
        `"use strict"; return (${expression});`,
      );
      _cachedExpression = expression;
      _cachedEvaluator = evaluator as ExpressionEvaluator;
      return evaluator as ExpressionEvaluator;
    } catch (error) {
      throw new ExpressionError(
        expression,
        `Invalid expression "${expression}": ${causeText(error)}`,
      );
    }
  }
}
