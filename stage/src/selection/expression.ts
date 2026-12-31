import { AtomSpecies } from "@molcrafts/molvis-core";
import type { Block, Frame, NumericColumn } from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import type { SceneIndex } from "../scene_index";

/**
 * Parses and evaluates boolean expressions for atom selection.
 */
type ExpressionEvaluator = (...args: unknown[]) => boolean;

/** Single-entry cache for compiled expression evaluators. */
let _cachedExpression: string | null = null;
let _cachedEvaluator: ExpressionEvaluator | null = null;

/** One handler per selection. Copy only columns the expression actually reads. */
class AtomColumns {
  private readonly columns = new Map<
    string,
    NumericColumn | string[] | boolean[]
  >();
  private readonly count: number;

  constructor(private readonly block: Block | null) {
    this.count = block?.nRows ?? 0;
  }

  get(
    atom: { row: number; attributes?: Record<string, unknown> },
    key: string | symbol,
  ): unknown {
    if (typeof key === "symbol") return undefined;
    if (atom.attributes && Object.hasOwn(atom.attributes, key)) {
      // Undo can leave an undefined attribute, restoring frame lookup.
      const value = atom.attributes[key];
      if (value !== undefined) return value;
    }

    let column = this.columns.get(key);
    if (!column) {
      if (!this.block?.has(key)) {
        throw new ReferenceError(`Unknown atom column: ${key}`);
      }
      const data = this.block.copy(key);
      if (!("length" in data)) {
        throw new TypeError(`Unsupported complex atom column: ${key}`);
      }
      column = data;
      this.columns.set(key, column);
    }

    // An edit-only atom has no corresponding frame row.
    const row = atom.row;
    if (row >= this.count) return undefined;
    if (column.length !== this.count) {
      const width = column.length / this.count;
      return column.slice(row * width, (row + 1) * width);
    }
    const value = column[row];
    // Allow numeric comparisons and arithmetic without rounding large IDs.
    return typeof value === "bigint" && Number.isSafeInteger(Number(value))
      ? Number(value)
      : value;
  }
}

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
    const columns = new AtomColumns(atomSource.frameBlock);

    for (const atomId of atomSource.getAllIds()) {
      const meta = atomSource.getMeta(atomId);
      if (!meta) continue;

      // Only extra attributes (e.g. an edited charge) override frame data.
      // Scene identity, position and display species are separate variables.
      const {
        type: _type,
        atomId: _id,
        position,
        element,
        ...attributes
      } = meta;
      const { x, y, z } = position;
      const atom = new Proxy({ row: atomId, attributes }, columns);
      if (evaluator(atom, x, y, z, element, atomId, atomId)) {
        matchingAtomIds.push(atomId);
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
    const species = new AtomSpecies(atomsBlock);
    const elements = species.has() ? species.symbols() : undefined;
    const columns = new AtomColumns(atomsBlock);
    let coords = viewAtomCoords(atomsBlock);

    for (let i = 0; i < count; i++) {
      // A lazy column copy can grow WASM memory and detach earlier views.
      if (coords && !coords.x.length) coords = viewAtomCoords(atomsBlock);
      const x = coords?.x[i];
      const y = coords?.y[i];
      const z = coords?.z[i];
      const element = elements?.[i];
      const atom = new Proxy({ row: i }, columns);
      if (evaluator(atom, x, y, z, element, i, i)) {
        indices.push(i);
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
      throw new Error(`Invalid expression: ${expression}`);
    }
  }
}
