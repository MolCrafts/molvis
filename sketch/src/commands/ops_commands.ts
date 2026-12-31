import type { Point } from "../geometry/plane";
import { buildRingTemplate, type RingKind } from "../geometry/ring_template";
import { DEFAULT_BOND_LENGTH, findAtom, SNAP_RADIUS } from "../geometry/snap";
import type { MoleculeGraph } from "../molecule_graph";
import { SketchCommand } from "../sketch_command";
import type { Atom2D, Bond2D, MoleculeData } from "../types";
import { CompositeCommand } from "./composite_command";
import { AddBondCommand, adjustBondHydrogens } from "./edit_commands";
import { PlacementCommand } from "./placement_command";

export class RingValenceError extends Error {}

export class PlaceRingCommand extends PlacementCommand {
  /**
   * @param bondLength - edge length (document units). Same as sketcher bond
   *   length; ring circumradius is derived (RDKit/OpenBabel), not free-form.
   *   The 5th ctor arg was previously misused as circumradius — call sites
   *   must pass bond length or omit for DEFAULT_BOND_LENGTH.
   */
  constructor(
    graph: MoleculeGraph,
    private readonly size: number,
    private readonly cx: number,
    private readonly cy: number,
    private readonly bondLength: number | undefined,
    private readonly kind: RingKind,
    private readonly rotationRad = -Math.PI / 2,
    private readonly clockwise = false,
    private readonly color?: string,
  ) {
    super(graph);
  }

  /** Throws before editing if benzene's required bonds would overfill a carbon. */
  protected place(): void {
    const ring = buildRingTemplate(
      this.size,
      this.cx,
      this.cy,
      this.bondLength ?? DEFAULT_BOND_LENGTH,
      this.kind,
      this.rotationRad,
      this.clockwise,
    );
    const mergeRadius = Math.min(SNAP_RADIUS, ring.bondLength * 0.42);
    const snaps = ring.vertices.map((v) =>
      findAtom(this.graph, v.x, v.y, mergeRadius),
    );
    const existing = ring.edges.map(([a, b]) => {
      const i = snaps[a];
      const j = snaps[b];
      return i === null || j === null ? null : this.graph.findBondIndex(i, j);
    });
    const before = this.graph.getMoleculeData();
    const benzene =
      this.kind === "benzene"
        ? this.planBenzene(before, snaps, existing)
        : null;

    const indexMap = ring.vertices.map(
      (v, index) =>
        snaps[index] ??
        this.graph.addAtomInternal({
          element: "C",
          ...v,
          ...(this.color ? { color: this.color } : {}),
        }),
    );
    ring.edges.forEach(([a, b], edgeIdx) => {
      const existingBond = existing[edgeIdx];
      if (existingBond !== null) {
        if (this.color) {
          this.graph.setBondInternal(existingBond, {
            ...before.bonds[existingBond],
            color: this.color,
          });
        }
        return;
      }
      new AddBondCommand(this.graph, {
        i: indexMap[a],
        j: indexMap[b],
        order: benzene?.doubles.has(edgeIdx) ? 2 : 1,
        ...(this.color ? { color: this.color } : {}),
      }).do();
    });
    if (benzene) {
      for (const [k, index] of snaps.entries()) {
        if (index === null) continue;
        const atom = this.graph.getAtom(index);
        if (atom.element !== "C" || !atom.hydrogens) continue;
        const room = 4 - benzene.valences[k];
        if (atom.hydrogens > room) {
          this.graph.setAtomInternal(index, { ...atom, hydrogens: room });
        }
      }
    }
  }

  private planBenzene(
    before: MoleculeData,
    snaps: (number | null)[],
    existing: (number | null)[],
  ): { doubles: Set<number>; valences: number[] } {
    const n = snaps.length;
    const valences = new Array<number>(n).fill(2);
    // Edge k joins vertices k and k+1. Reserve each missing single first.
    const available = snaps.map((atom, k) => {
      if (atom === null) return true;
      // Ring bonds can displace a carbon's implicit H, never an actual bond.
      const carbon = before.atoms[atom].element === "C";
      let valence = carbon ? 0 : (before.atoms[atom].hydrogens ?? 0);
      let multiple = false;
      for (const bond of before.bonds) {
        if (bond.i !== atom && bond.j !== atom) continue;
        valence += bond.order;
        if (bond.order > 1) multiple = true;
      }
      if (existing[(k + n - 1) % n] === null) valence++;
      if (existing[k] === null) valence++;
      if (carbon && valence > 4) {
        throw new RingValenceError("Ring would exceed carbon valence four");
      }
      valences[k] = valence;
      return !multiple && valence < 4;
    });

    // Start after a gap so each uninterrupted run takes its first edge and
    // every other edge thereafter. With no gaps, start at edge zero.
    const start =
      existing.findIndex((bond, k) => bond !== null || !available[k]) + 1;
    const doubles = new Set<number>();
    for (let offset = 0; offset < n; offset++) {
      const k = (start + offset) % n;
      const next = (k + 1) % n;
      if (existing[k] !== null || !available[k] || !available[next]) continue;
      doubles.add(k);
      valences[k]++;
      valences[next]++;
      available[k] = false;
      available[next] = false;
    }
    return { doubles, valences };
  }
}

export class CycleBondOrderCommand extends SketchCommand {
  private change?: SetBondOrderCommand;

  constructor(
    private readonly graph: MoleculeGraph,
    private readonly bondIndex: number,
  ) {
    super();
  }

  do(): void {
    const { order } = this.graph.getBond(this.bondIndex);
    this.change = new SetBondOrderCommand(
      this.graph,
      this.bondIndex,
      order === 1 ? 2 : order === 2 ? 3 : 1,
    );
    this.change.do();
  }

  undo(): void {
    this.change?.undo();
  }
}

/** Replace one atom's element symbol without changing its topology. */
export class SetAtomElementCommand extends SketchCommand {
  private previous?: Atom2D;

  constructor(
    private readonly graph: MoleculeGraph,
    private readonly atomIndex: number,
    private readonly element: string,
  ) {
    super();
  }

  do(): void {
    const atom = this.graph.getAtom(this.atomIndex);
    this.previous = atom;
    if (this.element === atom.element) return;
    this.graph.setAtomInternal(this.atomIndex, {
      ...atom,
      element: this.element,
      hydrogens: undefined,
    });
  }

  undo(): void {
    if (this.previous)
      this.graph.setAtomInternal(this.atomIndex, this.previous);
  }
}

/** Set an existing bond to the active order, clearing invalid stereo. */
export class SetBondOrderCommand extends SketchCommand {
  private previous?: Bond2D;
  private restoreHydrogens?: () => void;

  constructor(
    private readonly graph: MoleculeGraph,
    private readonly bondIndex: number,
    private readonly order: 1 | 2 | 3,
  ) {
    super();
  }

  do(): void {
    const bond = this.graph.getBond(this.bondIndex);
    this.previous = bond;
    this.graph.setBondInternal(this.bondIndex, {
      ...bond,
      order: this.order,
      stereo: this.order === 1 ? bond.stereo : "none",
    });
    this.restoreHydrogens = adjustBondHydrogens(
      this.graph,
      bond,
      bond.order - this.order,
    );
  }

  undo(): void {
    if (!this.previous) return;
    this.graph.setBondInternal(this.bondIndex, this.previous);
    this.restoreHydrogens?.();
  }
}

export class SetBondStereoCommand extends SketchCommand {
  private previous: Bond2D | null = null;

  constructor(
    private readonly graph: MoleculeGraph,
    private readonly bondIndex: number,
    private readonly stereo: "none" | "up" | "down",
  ) {
    super();
  }

  do(): void {
    const b = this.graph.getBond(this.bondIndex);
    this.previous = b;
    if (b.order !== 1) return;
    this.graph.setBondInternal(
      this.bondIndex,
      b.stereo === this.stereo && this.stereo !== "none"
        ? { ...b, i: b.j, j: b.i }
        : { ...b, stereo: this.stereo },
    );
  }

  undo(): void {
    if (!this.previous) return;
    this.graph.setBondInternal(this.bondIndex, this.previous);
    this.previous = null;
  }
}

export class AdjustAtomChargeCommand extends SketchCommand {
  private readonly charges: (number | undefined)[] = [];

  constructor(
    private readonly graph: MoleculeGraph,
    private readonly atomIndex: number,
    private readonly delta: number,
  ) {
    super();
  }

  do(): void {
    const a = this.graph.getAtom(this.atomIndex);
    this.graph.setAtomInternal(this.atomIndex, {
      ...a,
      charge: (a.charge ?? 0) + this.delta,
    });
    this.charges.push(a.charge);
  }

  undo(): void {
    if (!this.charges.length) return;
    const a = this.graph.getAtom(this.atomIndex);
    this.graph.setAtomInternal(this.atomIndex, {
      ...a,
      charge: this.charges.at(-1),
    });
    this.charges.pop();
  }
}

class MoveAtomCommand extends SketchCommand {
  private readonly positions: Point[] = [];

  constructor(
    private readonly graph: MoleculeGraph,
    private readonly index: number,
    private readonly dx: number,
    private readonly dy: number,
  ) {
    super();
  }

  do(): void {
    const atom = this.graph.getAtom(this.index);
    this.graph.setAtomInternal(this.index, {
      ...atom,
      x: atom.x + this.dx,
      y: atom.y + this.dy,
    });
    this.positions.push({ x: atom.x, y: atom.y });
  }

  undo(): void {
    const before = this.positions.at(-1);
    if (!before) return;
    this.graph.setAtomInternal(this.index, {
      ...this.graph.getAtom(this.index),
      ...before,
    });
    this.positions.pop();
  }
}

export class MoveSelectionCommand extends CompositeCommand {
  constructor(
    graph: MoleculeGraph,
    atomIndices: number[],
    dx: number,
    dy: number,
  ) {
    super(
      [...new Set(atomIndices)]
        .sort((a, b) => a - b)
        .map((index) => new MoveAtomCommand(graph, index, dx, dy)),
    );
  }
}

export class ClearDocumentCommand extends SketchCommand {
  private before: MoleculeData | null = null;

  constructor(private readonly graph: MoleculeGraph) {
    super();
  }

  do(): void {
    this.before = this.graph.getMoleculeData();
    this.graph.replaceAll({ atoms: [], bonds: [] });
  }

  undo(): void {
    if (this.before) {
      this.graph.replaceAll(this.before);
      this.before = null;
    }
  }
}
