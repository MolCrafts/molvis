import type { FragmentTemplate } from "../geometry/fragment_templates";
import { DEFAULT_BOND_LENGTH } from "../geometry/snap";
import {
  cloneMoleculeData,
  MoleculeGraph,
  withHydrogenDelta,
} from "../molecule_graph";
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

type PlacementInputs = PlaceFragmentOptions &
  Pick<FragmentTemplate, "data" | "rootIndex" | "attachMode">;

/**
 * Insert a fragment template as one undo step.
 *
 * Free place: translate so root is at (x, y).
 * Merge attach: root coincides with target; root atom is not duplicated.
 * Bond attach: root is placed one bond-length from target along `bondDir`.
 */
export class PlaceFragmentCommand extends SketchCommand {
  private before: MoleculeData | null = null;
  private readonly inputs: PlacementInputs;

  constructor(
    private readonly graph: MoleculeGraph,
    template: FragmentTemplate,
    options: PlaceFragmentOptions,
  ) {
    super();
    const { data, rootIndex, attachMode } = template;
    const { x, y, targetAtom, color, bondDir } = options;
    this.inputs = {
      data: cloneMoleculeData(data),
      rootIndex,
      attachMode,
      x,
      y,
      targetAtom,
      color,
      bondDir: bondDir && { x: bondDir.x, y: bondDir.y },
    };
  }

  do(): void {
    // Replay the same fragment, resolving its target against the current drawing.
    const inputs = this.inputs;
    const { rootIndex, attachMode, targetAtom, color } = inputs;
    const fragment = new MoleculeGraph();
    fragment.loadMoleculeData(inputs.data);
    const data = fragment.getMoleculeData();
    if (
      !Number.isInteger(rootIndex) ||
      rootIndex < 0 ||
      rootIndex >= data.atoms.length
    ) {
      throw new Error(`fragment rootIndex out of range: ${rootIndex}`);
    }
    const root = data.atoms[rootIndex];
    let { x, y } = inputs;
    if (targetAtom !== undefined) {
      const target = this.graph.getAtom(targetAtom);
      x = target.x;
      y = target.y;
      if (attachMode === "bond") {
        const dir = inputs.bondDir ?? { x: 1, y: 0 };
        const len = Math.hypot(dir.x, dir.y) || 1;
        x += (dir.x / len) * DEFAULT_BOND_LENGTH;
        y += (dir.y / len) * DEFAULT_BOND_LENGTH;
      }
    }

    const before = this.graph.getMoleculeData();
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

    // Template counts already account for internal bonds.
    let attachmentOrder = 0;
    if (targetAtom !== undefined && attachMode === "bond") {
      attachmentOrder = 1;
      bonds.push({
        i: targetAtom,
        j: indexMap[rootIndex],
        order: 1,
        ...override,
      });
    }
    for (const bond of data.bonds) {
      const i = indexMap[bond.i];
      const j = indexMap[bond.j];
      if (i === targetAtom || j === targetAtom) attachmentOrder += bond.order;
      bonds.push({
        ...bond,
        i,
        j,
        ...override,
      });
    }

    if (targetAtom !== undefined && attachmentOrder > 0) {
      atoms[targetAtom] = withHydrogenDelta(
        atoms[targetAtom],
        -attachmentOrder,
      );
    }
    this.graph.replaceAll({ atoms, bonds });
    this.before = before;
  }

  undo(): void {
    if (this.before) {
      this.graph.replaceAll(this.before);
      this.before = null;
    }
  }
}
