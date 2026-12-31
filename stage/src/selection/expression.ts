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

// biome-ignore lint/complexity/noStaticOnlyClass: ExpressionSelector groups related static methods for selection evaluation
export class ExpressionSelector {
  /**
   * Select atoms based on a boolean expression from SceneIndex.
   * returns logical atom ids.
   */
  static select(sceneIndex: SceneIndex, expression: string): number[] {
    const matchingAtomIds: number[] = [];
    const evaluator = ExpressionSelector.createEvaluator(expression);

    const atomSource = sceneIndex.metaRegistry.atoms;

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
      } catch (_e) {
        // Ignore errors
      }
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

  /**
   * Project files and RPC parameters are untrusted. The interactive compiler
   * accepts JavaScript, so check every token before compiling an imported
   * predicate. Allow frame fields, Math and array membership, never arbitrary
   * property access, globals, assignments or statements.
   */
  static isPortable(value: unknown): value is string {
    if (typeof value !== "string") return false;
    if (!value.trim()) return true;
    // Sticky matching rejects gaps. An array literal can only end in a
    // membership test, so brackets cannot introduce property access.
    const token = new RegExp(
      [
        /(?:x|y|z|element|id|index|true|false|atom\.(?:x|y|z|element|atomId))\b/
          .source,
        /Math\.(\w+)\b/.source,
        /(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?|'[\w +.-]*'|"[\w +.-]*"/.source,
        /\s+|\)/.source,
        /(\[|\]\s*\.\s*includes\s*\(|\/(?![*/])|[!=]==?|[<>]=?|&&|\|\||\?\?|[!%*(,?:]|\+(?!\+)|-(?!-))/
          .source,
      ].join("|"),
      "y",
    );
    // Grouping can preserve a function reference. Math calls and array
    // membership tests always return values, regardless of their arguments.
    const groups: {
      call: boolean;
      priorBranchesCallable: boolean;
      bareReference: boolean;
    }[] = [];
    let previous: "operator" | "value" | "function" = "operator";
    while (token.lastIndex < value.length) {
      const match = token.exec(value);
      if (!match) return false;
      const [text, mathName, operator] = match;
      if (!text.trim()) continue;
      if (mathName) {
        if (!Object.hasOwn(Math, mathName)) return false;
        previous =
          typeof Math[mathName as keyof Math] === "function"
            ? "function"
            : "value";
        continue;
      }
      if (text === ")") {
        const group = groups.pop();
        if (!group) return false;
        if (group.call || !group.priorBranchesCallable || !group.bareReference)
          previous = "value";
        continue;
      }
      // Division requires a left operand. Never admit a regexp literal.
      if (operator === "/" && previous !== "value") return false;
      const group = groups.at(-1);
      if (operator === "(" || operator === "[") {
        if (previous === "value") return false;
        if (operator === "[" && previous !== "operator") return false;
        // The token between the array and the includes arguments consumes
        // both delimiters, so one stack entry spans the whole test.
        groups.push({
          call: operator === "[" || previous === "function",
          priorBranchesCallable: true,
          bareReference: true,
        });
      } else if (operator && group && !group.call) {
        // A condition does not determine the result type. Every result
        // branch must yield a function before the group may be called.
        if (operator === ":") {
          group.priorBranchesCallable &&=
            group.bareReference && previous === "function";
        }
        if (operator === ",") group.priorBranchesCallable = true;
        // Every operand of a ?? chain can supply this branch's result.
        // Check each left operand here and the last one at ':' or ')'.
        group.bareReference =
          operator === "??"
            ? group.bareReference && previous === "function"
            : operator === "?" || operator === ":" || operator === ",";
      }
      previous = operator ? "operator" : "value";
    }
    try {
      ExpressionSelector.compile(value);
      return true;
    } catch {
      return false;
    }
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
      throw new Error(`Invalid expression: ${expression}`);
    }
  }
}
