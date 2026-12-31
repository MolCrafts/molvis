import type { FragmentTemplate } from "../geometry/fragment_templates";
import { DEFAULT_BOND_LENGTH } from "../geometry/snap";
import { MoleculeGraph } from "../molecule_graph";
import { SketchCommand } from "../sketch_command";
import type { MoleculeData } from "../types";

export interface PlaceFragmentOptions {
  /** Document point for free placement (root lands here). */
  x: number;
  y: number;
  /**
   * When set with attachMode `merge` or `bond`, attach to this existing atom.
   * For free placement leave undefined.
   */
  targetAtom?: number;
  /**
   * Direction from target → root for `bond` attach (unit vector).
   * Defaults to +x when omitted.
   */
  bondDir?: { x: number; y: number };
  color?: string;
}

/**
 * Insert a fragment template as one undo step.
 *
 * Free place: translate so root is at (x, y).
 * Merge attach: root coincides with target; root atom is not duplicated.
 * Bond attach: root is placed one bond-length from target along `bondDir`.
 */
export class PlaceFragmentCommand extends SketchCommand {
  private before: MoleculeData | null = null;
  private after: MoleculeData | null = null;

  constructor(
    private readonly graph: MoleculeGraph,
    private readonly template: FragmentTemplate,
    private readonly options: PlaceFragmentOptions,
  ) {
    super();
  }

  do(): void {
    const before = this.graph.getMoleculeData();
    // Redo must replay the successful edit even if the caller reused its inputs.
    const after = this.after ?? this.place(before);
    this.graph.replaceAll(after);
    this.before = before;
    this.after = after;
  }

  private place(before: MoleculeData): MoleculeData {
    const { rootIndex, attachMode } = this.template;
    // Validate and materialize all fields, including those exposed by getters.
    const fragment = new MoleculeGraph();
    fragment.loadMoleculeData(this.template.data);
    const data = fragment.getMoleculeData();
    if (
      !Number.isInteger(rootIndex) ||
      rootIndex < 0 ||
      rootIndex >= data.atoms.length
    ) {
      throw new Error(`fragment rootIndex out of range: ${rootIndex}`);
    }

    const root = data.atoms[rootIndex];
    const { targetAtom, color } = this.options;
    let { x, y } = this.options;
    if (targetAtom !== undefined) {
      const target = this.graph.getAtom(targetAtom);
      x = target.x;
      y = target.y;
      if (attachMode === "bond") {
        const dir = this.options.bondDir ?? { x: 1, y: 0 };
        const len = Math.hypot(dir.x, dir.y) || 1;
        x += (dir.x / len) * DEFAULT_BOND_LENGTH;
        y += (dir.y / len) * DEFAULT_BOND_LENGTH;
      }
    }

    const atoms = [...before.atoms];
    const bonds = [...before.bonds];
    const override = color ? { color } : {};
    const indexMap = data.atoms.map((atom, index) => {
      if (
        index === rootIndex &&
        targetAtom !== undefined &&
        attachMode === "merge"
      ) {
        return targetAtom;
      }
      const placedIndex = atoms.length;
      atoms.push({
        ...atom,
        x: x + (atom.x - root.x),
        y: y + (atom.y - root.y),
        ...override,
      });
      return placedIndex;
    });

    if (targetAtom !== undefined && attachMode === "bond") {
      bonds.push({
        i: targetAtom,
        j: indexMap[rootIndex],
        order: 1,
        ...override,
      });
    }
    for (const bond of data.bonds) {
      bonds.push({
        ...bond,
        i: indexMap[bond.i],
        j: indexMap[bond.j],
        ...override,
      });
    }

    return { atoms, bonds };
  }

  undo(): void {
    if (this.before) {
      this.graph.replaceAll(this.before);
      this.before = null;
    }
  }
}
