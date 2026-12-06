import { toDomainUint } from "@molcrafts/molvis-core";
import { Block } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "./setup_wasm";
import {
  captureStructuralSelectionSnapshot,
  type ReconcilableSelection,
  reconcileSelectionAfterStructuralUpdate,
} from "../src/selection_reconciler";

function makeSelection(opts: {
  atoms?: number[];
  hasExpression?: boolean;
  reapplyOk?: boolean;
}): ReconcilableSelection & { log: string[] } {
  const log: string[] = [];
  return {
    log,
    getSelectedAtomIds: () => opts.atoms ?? [],
    hasExpressionSelectionContext: () => opts.hasExpression ?? false,
    reapplyLastExpression: () => {
      log.push("reapply");
      return opts.reapplyOk ?? false;
    },
    clearSelection: () => log.push("clear"),
    replaceAtomsByIds: (ids) => log.push(`replace:${[...ids].join(",")}`),
  };
}

/** Drawn atoms whose `id` column is `ids`. */
function drawn(ids: number[]): Block {
  const atoms = new Block();
  atoms.set("x", new Float64Array(ids.length));
  atoms.set("id", toDomainUint(ids));
  return atoms;
}

describe("selection_reconciler", () => {
  it("snapshots the selected atoms' identities and the expression flag", () => {
    const sel = makeSelection({ atoms: [2, 0], hasExpression: true });
    const snap = captureStructuralSelectionSnapshot(sel, drawn([10, 11, 12]));
    expect(snap.atoms).toEqual([12, 10]);
    expect(snap.hasExpressionSelection).toBe(true);
  });

  it("takes the row as identity without an id column, and past the rows the drawn id", () => {
    const atoms = new Block();
    atoms.set("x", new Float64Array(2));
    const sel = makeSelection({ atoms: [1, 5] });
    expect(captureStructuralSelectionSnapshot(sel, atoms).atoms).toEqual([
      1, 5,
    ]);
  });

  it("re-evaluates an expression selection", () => {
    const sel = makeSelection({ reapplyOk: true });
    reconcileSelectionAfterStructuralUpdate(
      sel,
      { atoms: [], hasExpressionSelection: true },
      drawn([0]),
    );
    expect(sel.log).toEqual(["reapply"]);
  });

  it("clears when expression re-evaluation fails", () => {
    const sel = makeSelection({ reapplyOk: false });
    reconcileSelectionAfterStructuralUpdate(
      sel,
      { atoms: [5], hasExpressionSelection: true },
      drawn([5]),
    );
    expect(sel.log).toEqual(["reapply", "clear"]);
  });

  it("puts a manual selection back on the same atoms after rows shift", () => {
    const sel = makeSelection({});
    reconcileSelectionAfterStructuralUpdate(
      sel,
      { atoms: [12, 10, 99], hasExpressionSelection: false },
      drawn([10, 12, 13]),
    );
    expect(sel.log).toEqual(["replace:1,0"]);
  });

  it("clears a manual selection whose atoms are all gone", () => {
    const sel = makeSelection({});
    reconcileSelectionAfterStructuralUpdate(
      sel,
      { atoms: [7, 8], hasExpressionSelection: false },
      drawn([1, 2]),
    );
    expect(sel.log).toEqual(["clear"]);
  });
});
