import { AtomSpecies } from "@molcrafts/molvis-core";
import type { Frame } from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import type { SceneIndex } from "../scene_index";

/**
 * Parses and evaluates boolean expressions for atom selection.
 */
type ExpressionEvaluator = (...args: unknown[]) => boolean;

export class SelectionExpressionError extends Error {}

/** Single-entry cache for compiled expression evaluators. */
let _cachedExpression: string | null = null;
let _cachedEvaluator: ExpressionEvaluator | null = null;

// biome-ignore lint/complexity/noStaticOnlyClass: ExpressionSelector groups related static methods for selection evaluation
export class ExpressionSelector {
  /**
   * Select atoms based on a boolean expression from SceneIndex.
   * Return logical atom ids. A single successful evaluation, even false,
   * means the expression was usable on this scene.
   */
  static select(
    sceneIndex: SceneIndex,
    expression: string,
    onAllErrors: "ignore" | "throw" = "ignore",
  ): number[] {
    const matchingAtomIds: number[] = [];
    const evaluator = ExpressionSelector.createEvaluator(expression);

    const atomSource = sceneIndex.metaRegistry.atoms;
    let evaluated = false;
    let firstFailure: { error: unknown } | undefined;

    for (const atomId of atomSource.getAllIds()) {
      const meta = atomSource.getMeta(atomId);
      if (!meta) continue;

      const { x, y, z } = meta.position;
      const element = meta.element;
      const index = atomId;
      const atomProxy = { ...meta };

      try {
        if (evaluator(atomProxy, x, y, z, element, atomId, index)) {
          matchingAtomIds.push(atomId);
        }
        evaluated = true;
      } catch (error) {
        firstFailure ??= { error };
      }
    }
    if (onAllErrors === "throw" && !evaluated && firstFailure) {
      const { error } = firstFailure;
      throw new SelectionExpressionError(
        error instanceof Error ? error.message : String(error),
      );
    }
    return matchingAtomIds;
  }

  /**
   * Select atoms based on a boolean expression from a Frame.
   * returns atom indices.
   */
  static selectFromFrame(frame: Frame, expression: string): number[] {
    const indices: number[] = [];
    const evaluator = ExpressionSelector.createEvaluator(expression);

    if (!frame.has("atoms")) return [];
    const atomsBlock = frame.get("atoms");

    const count = atomsBlock.nRows;
    const coords = viewAtomCoords(atomsBlock);
    const xCol = coords?.x;
    const yCol = coords?.y;
    const zCol = coords?.z;
    const elCol = new AtomSpecies(atomsBlock).has()
      ? new AtomSpecies(atomsBlock).symbols()
      : undefined;

    if (!xCol || !yCol || !zCol || !elCol) return [];

    for (let i = 0; i < count; i++) {
      const x = xCol[i];
      const y = yCol[i];
      const z = zCol[i];
      const element = elCol[i];
      // Proxy is limited for frame unless we construct full object,
      // but for perf we might skip if not needed by expression?
      // For consistency let's provide basic props
      const atomProxy = { x, y, z, element, atomId: i };

      try {
        if (evaluator(atomProxy, x, y, z, element, i, i)) {
          indices.push(i);
        }
      } catch (_e) {
        // Ignore
      }
    }
    return indices;
  }

  /**
   * Compile an expression, throwing on syntax error. Exposed so the pipeline's
   * {@link ExpressionSelectionModifier} validates through the *exact same*
   * compile path used for evaluation — a separate validation compile could
   * accept an expression that then throws at eval time (or vice versa).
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
    } catch (_e) {
      throw new SelectionExpressionError(`Invalid expression: ${expression}`);
    }
  }
}
