import { AtomSpecies } from "@molcrafts/molvis-core";
import type { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { resolveAtomCoordColumns } from "../io/atom_coords";
import type { PipelineContext, ValidationResult } from "../pipeline/types";
import type { SceneIndex } from "../scene_index";

type ExpressionEvaluator = (...args: unknown[]) => boolean;
type EvaluatorFactory = (this: object) => ExpressionEvaluator;

export class SelectionExpressionError extends SyntaxError {}

// Only standard expression helpers may resolve outside the frame. Host
// globals such as window.name must never substitute for missing columns.
// Store names so optional constructors such as Float16Array are only
// resolved if an expression uses them.
const expressionGlobals = new Set<PropertyKey>([
  "Math",
  "Number",
  "BigInt",
  "String",
  "Boolean",
  "Array",
  "ArrayBuffer",
  "SharedArrayBuffer",
  "DataView",
  "Int8Array",
  "Int16Array",
  "Int32Array",
  "Uint8Array",
  "Uint8ClampedArray",
  "Uint16Array",
  "Uint32Array",
  "BigInt64Array",
  "BigUint64Array",
  "Float16Array",
  "Float32Array",
  "Float64Array",
  "Object",
  "Set",
  "Map",
  "RegExp",
  "Date",
  "JSON",
  "Infinity",
  "NaN",
  "undefined",
  "isFinite",
  "isNaN",
  "parseFloat",
  "parseInt",
]);

// Cache code only. A frame's columns and their values belong to a single pass.
let cached:
  | { expression: string; scoped: boolean; factory: EvaluatorFactory }
  | undefined;

/** Copy only referenced columns. A later WASM allocation can detach an earlier view. */
function columnReader(atoms: Block, name: string) {
  const values = atoms.copy(name);
  const valid = atoms.validity(name);
  const count = atoms.nRows;
  const vector = atoms.shape(name).length > 1;
  return (row: number) => {
    if (row >= count) return undefined;
    if (valid?.[row] === 0) return null;
    if ("real" in values)
      return { real: values.real[row], imag: values.imag[row] };
    if (vector) {
      const width = values.length / count;
      return values.slice(row * width, (row + 1) * width);
    }
    const value = values[row];
    if (typeof value !== "bigint") return value;
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : value;
  };
}

/** One handler per selection. Copy only columns the expression actually reads. */
class AtomColumns {
  private readonly readers = new Map<string, ReturnType<typeof columnReader>>();

  constructor(private readonly block: Block | null) {}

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

    let read = this.readers.get(key);
    if (!read) {
      if (!this.block?.has(key)) {
        throw new ReferenceError(`Unknown atom column "${key}"`);
      }
      read = columnReader(this.block, key);
      this.readers.set(key, read);
    }
    return read(atom.row);
  }
}

export class ExpressionSelector {
  // Validation evaluates all rows, including conditional references. Hand the
  // result to apply once, within the same pipeline pass, without re-evaluating.
  private readonly prepared = new WeakMap<
    PipelineContext,
    { frame: Frame; expression: string; indices: number[] }
  >();

  validate(
    frame: Frame,
    expression: string,
    context: PipelineContext,
  ): ValidationResult {
    this.prepared.delete(context);
    if (!expression?.trim()) return { valid: true };
    try {
      const indices = ExpressionSelector.selectFromFrame(frame, expression);
      this.prepared.set(context, { frame, expression, indices });
      return { valid: true };
    } catch (error) {
      return { valid: false, errors: [(error as Error).message] };
    }
  }

  indices(
    frame: Frame,
    expression: string,
    context: PipelineContext,
  ): number[] {
    const result = this.prepared.get(context);
    this.prepared.delete(context);
    if (result?.frame === frame && result.expression === expression)
      return result.indices;
    return expression?.trim()
      ? ExpressionSelector.selectFromFrame(frame, expression)
      : [];
  }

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
    const evaluator = ExpressionSelector.compile(expression);

    const atomSource = sceneIndex.metaRegistry.atoms;
    const columns = new AtomColumns(atomSource.frameBlock);
    let evaluated = false;
    let firstFailure: { error: unknown } | undefined;

    for (const atomId of atomSource.getAllIds()) {
      const meta = atomSource.getMeta(atomId);
      if (!meta) continue;

      // The aliases mean the same here as in the pipeline: atomId is the row,
      // element the displayed symbol, x, y and z the position. An edited
      // attribute overrides its column, and columns[name] is always as stored.
      const { type: _type, position, element, ...edited } = meta;
      const { x, y, z } = position;
      const attributes = {
        ...edited,
        x,
        y,
        z,
        element: element || undefined,
      };
      const atom = new Proxy({ row: atomId, attributes }, columns);
      const stored = new Proxy({ row: atomId }, columns);
      try {
        if (evaluator(atom, x, y, z, element, atomId, atomId, stored)) {
          matchingAtomIds.push(atomId);
        }
        evaluated = true;
      } catch (error) {
        // Direct selections reject unknown names even after a match.
        if (onAllErrors === "ignore" && error instanceof ReferenceError) {
          throw error;
        }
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

  /** Evaluate against the current atoms block and return zero-based row indices. */
  static selectFromFrame(frame: Frame, expression: string): number[] {
    if (!frame.has("atoms")) {
      ExpressionSelector.compile(expression);
      return [];
    }
    const atoms = frame.get("atoms");
    const count = atoms.nRows;
    const names = atoms.keys().filter((key) => atoms.shape(key).length === 1);
    const coords = resolveAtomCoordColumns(atoms);
    let row = 0;
    const readers = new AtomColumns(atoms);
    const current = {
      get row() {
        return row;
      },
    };
    const fields: Record<string, unknown> = Object.create(null);
    for (const name of names) {
      Object.defineProperty(fields, name, {
        enumerable: true,
        get: () => readers.get(current, name),
      });
    }
    const columns = new Proxy(fields, {
      get(target, key) {
        if (Object.hasOwn(target, key)) return Reflect.get(target, key);
        // Vector columns require explicit atom or columns access.
        return readers.get(current, key);
      },
    });
    // Legacy atom aliases take precedence. The raw columns remain available
    // through columns[name], even when a file supplies a conflicting label.
    const hasAtomicNumber = atoms.has("atomic_number");
    let symbols: string[] | undefined;
    const atom = Object.create(columns, {
      atomId: { enumerable: true, get: () => row },
      x: { enumerable: true, get: () => columns[coords?.x ?? "x"] },
      y: { enumerable: true, get: () => columns[coords?.y ?? "y"] },
      z: { enumerable: true, get: () => columns[coords?.z ?? "z"] },
      element: {
        enumerable: true,
        get() {
          if (!hasAtomicNumber) return columns.element;
          symbols ??= new AtomSpecies(atoms).symbols();
          return symbols[row];
        },
      },
    });
    const scope = new Proxy(atom, {
      get(target, key) {
        if (typeof key === "string" && !(key in target)) {
          throw new ReferenceError(`Unknown scalar atom column "${key}"`);
        }
        return Reflect.get(target, key);
      },
      has(target, key) {
        // Claim unknown names so the column lookup reports them instead of
        // continuing into the global scope of the browser or Node.
        return key in target || !expressionGlobals.has(key);
      },
    });
    const evaluator = ExpressionSelector.createEvaluator(expression, scope);
    const indices: number[] = [];
    try {
      for (; row < count; row++) {
        if (evaluator(atom, row, row, columns)) indices.push(row);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(
        `Expression failed at row ${row}: ${message}. Available columns: ${names.join(", ") || "(none)"}`,
      );
    }
    return indices;
  }

  /** Compile the positional evaluator used by Compute Property and scene selection. */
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

  private static createEvaluator(
    expression: string,
    fields?: object,
  ): ExpressionEvaluator {
    const scoped = fields !== undefined;
    if (cached?.expression !== expression || cached.scoped !== scoped) {
      try {
        // Bind columns in an outer scope so file-supplied names never enter
        // source code. Strict parameters keep precedence over same-named fields.
        const params = scoped
          ? "atom, id, index, columns"
          : "atom, x, y, z, element, id, index, columns";
        const factory = new Function(`
          ${scoped ? "with (this)" : ""} {
            return function(${params}) {
              "use strict";
              return (${expression});
            }
          }
        `) as EvaluatorFactory;
        cached = { expression, scoped, factory };
      } catch {
        throw new SelectionExpressionError(`Invalid expression: ${expression}`);
      }
    }
    return cached.factory.call(fields ?? {});
  }
}
