import {
  cloneAtom,
  cloneBond,
  cloneMoleculeData,
  type MoleculeGraph,
  withHydrogenDelta,
} from "../molecule_graph";
import { SketchCommand } from "../sketch_command";
import type { Atom2D, Bond2D, MoleculeData } from "../types";

/** Import an edited document without discarding its reversible history. */
export class ReplaceMoleculeCommand extends SketchCommand {
  private before: MoleculeData | null = null;
  private readonly after: MoleculeData;

  constructor(
    private readonly graph: MoleculeGraph,
    data: MoleculeData,
  ) {
    super();
    this.after = cloneMoleculeData(data);
  }

  do(): void {
    this.before = this.graph.getMoleculeData();
    this.graph.replaceAll(this.after);
  }

  undo(): void {
    if (this.before) this.graph.replaceAll(this.before);
  }
}

export class AddAtomCommand extends SketchCommand {
  private index = -1;
  private readonly atom: Atom2D;

  constructor(
    private readonly graph: MoleculeGraph,
    atom: Atom2D,
  ) {
    super();
    this.atom = cloneAtom(atom);
  }

  do(): void {
    this.index = this.graph.addAtomInternal(this.atom);
  }

  undo(): void {
    if (this.index < 0) return;
    this.graph.removeAtomInternal(this.index);
    this.index = -1;
  }

  /** Index after do(); -1 before. */
  getAtomIndex(): number {
    return this.index;
  }
}

export class RemoveAtomCommand extends SketchCommand {
  private snapshot: ReturnType<MoleculeGraph["getMoleculeData"]> | null = null;

  constructor(
    private readonly graph: MoleculeGraph,
    private readonly index: number,
  ) {
    super();
  }

  do(): void {
    // Snapshot full graph so undo restores bonds + indices exactly.
    this.snapshot = this.graph.getMoleculeData();
    this.graph.removeAtomInternal(this.index);
  }

  undo(): void {
    if (this.snapshot) {
      this.graph.replaceAll(this.snapshot);
      this.snapshot = null;
    }
  }
}

/** Clamping at zero loses information, so undo restores the original counts. */
export function adjustBondHydrogens(
  graph: MoleculeGraph,
  bond: Bond2D,
  delta: number,
): () => void {
  const previous = new Map<number, number>();
  for (const index of [bond.i, bond.j]) {
    const atom = graph.getAtom(index);
    if (atom.hydrogens === undefined) continue;
    previous.set(index, atom.hydrogens);
    graph.setAtomInternal(index, withHydrogenDelta(atom, delta));
  }
  return () => {
    for (const [index, hydrogens] of previous) {
      graph.setAtomInternal(index, { ...graph.getAtom(index), hydrogens });
    }
  };
}

export class AddBondCommand extends SketchCommand {
  private index = -1;
  private readonly bond: Bond2D;
  private restoreHydrogens?: () => void;

  constructor(
    private readonly graph: MoleculeGraph,
    bond: Bond2D,
  ) {
    super();
    this.bond = cloneBond(bond);
  }

  do(): void {
    this.index = this.graph.addBondInternal(this.bond);
    this.restoreHydrogens = adjustBondHydrogens(
      this.graph,
      this.bond,
      -this.bond.order,
    );
  }

  undo(): void {
    if (this.index < 0) return;
    this.graph.removeBondInternal(this.index);
    this.restoreHydrogens?.();
    this.index = -1;
  }

  getBondIndex(): number {
    return this.index;
  }
}

export class RemoveBondCommand extends SketchCommand {
  private removed: Bond2D | null = null;
  private restoreHydrogens?: () => void;

  constructor(
    private readonly graph: MoleculeGraph,
    private readonly index: number,
  ) {
    super();
  }

  do(): void {
    this.removed = this.graph.removeBondInternal(this.index);
    this.restoreHydrogens = adjustBondHydrogens(
      this.graph,
      this.removed,
      this.removed.order,
    );
  }

  undo(): void {
    if (!this.removed) return;
    // Re-insert at original index if possible by rebuilding bond list.
    const data = this.graph.getMoleculeData();
    const bonds = data.bonds;
    bonds.splice(this.index, 0, this.removed);
    this.graph.replaceAll({ atoms: data.atoms, bonds });
    this.restoreHydrogens?.();
    this.removed = null;
  }
}
