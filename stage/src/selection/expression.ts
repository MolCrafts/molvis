import { AtomSpecies } from "@molcrafts/molvis-core";
import type { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { resolveAtomCoordColumns } from "../io/atom_coords";
import type { PipelineContext, ValidationResult } from "../pipeline/types";
import type { SceneIndex } from "../scene_index";

type ExpressionEvaluator = (...args: unknown[]) => boolean;
type EvaluatorFactory = (this: object) => ExpressionEvaluator;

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
  return (row: number) => {
    if (valid?.[row] === 0) return null;
    if ("real" in values)
      return { real: values.real[row], imag: values.imag[row] };
    const value = values[row];
    if (typeof value !== "bigint") return value;
    const number = Number(value);
    return Number.isSafeInteger(number) ? number : value;
  };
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
   * returns logical atom ids.
   */
  static select(sceneIndex: SceneIndex, expression: string): number[] {
    const matchingAtomIds: number[] = [];
    const evaluator = ExpressionSelector.compile(expression);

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
    const fields: Record<string, unknown> = Object.create(null);
    for (const name of names) {
      let read: ReturnType<typeof columnReader> | undefined;
      Object.defineProperty(fields, name, {
        enumerable: true,
        get: () => {
          read ??= columnReader(atoms, name);
          return read(row);
        },
      });
    }
    const columns = new Proxy(fields, {
      get(target, key) {
        if (typeof key === "string" && !Object.hasOwn(target, key)) {
          throw new ReferenceError(`Unknown atom column "${key}"`);
        }
        return Reflect.get(target, key);
      },
    });
    // Legacy atom aliases take precedence. The raw columns remain available
    // through columns[name], even when a file supplies a conflicting label.
    const hasAtomicNumber = atoms.has("atomic_number");
    let symbols: string[] | undefined;
    const atom = Object.create(columns, {
      atomId: { enumerable: true, get: () => row },
      x: { enumerable: true, get: () => fields[coords?.x ?? "x"] },
      y: { enumerable: true, get: () => fields[coords?.y ?? "y"] },
      z: { enumerable: true, get: () => fields[coords?.z ?? "z"] },
      element: {
        enumerable: true,
        get() {
          if (!hasAtomicNumber) return fields.element;
          symbols ??= new AtomSpecies(atoms).symbols();
          return symbols[row];
        },
      },
    });
    const scope = new Proxy(atom, {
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
          : "atom, x, y, z, element, id, index";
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
        throw new SyntaxError(`Invalid expression: ${expression}`);
      }
    }
    return cached.factory.call(fields ?? {});
  }
}
