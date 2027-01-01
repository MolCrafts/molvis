import { centroid, reflect, rotate } from "../geometry/plane";
import type { MoleculeGraph } from "../molecule_graph";
import { SketchCommand } from "../sketch_command";
import type { Atom2D } from "../types";
import { SetBondStereoCommand } from "./ops_commands";

/** Rotation in document radians, or the direction to flip. */
export type SelectionTransform = number | "horizontal" | "vertical";

export class TransformSelectionCommand extends SketchCommand {
  private before: Atom2D[] = [];
  private readonly wedges: SetBondStereoCommand[] = [];

  constructor(
    private readonly graph: MoleculeGraph,
    private readonly indices: readonly number[],
    private readonly transform: SelectionTransform,
  ) {
    super();
  }

  do(): void {
    const { graph, indices } = this;
    const transform = this.transform;
    this.before = indices.map((i) => graph.getAtom(i));
    const center = centroid(this.before);
    const points = this.before.map((atom) => {
      if (typeof transform === "number") return rotate(atom, center, transform);
      return transform === "horizontal"
        ? reflect(atom, { x: center.x, y: 0 }, { x: center.x, y: 1 })
        : reflect(atom, { x: 0, y: center.y }, { x: 1, y: center.y });
    });
    if (points.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y)))
      throw new Error("Transformed atom coordinates must be finite");

    indices.forEach((i, k) => {
      graph.setAtomInternal(i, { ...this.before[k], ...points[k] });
    });
    if (typeof transform === "number") return;

    // A reflection reverses handedness. Invert depth only for internal wedges.
    const selected = new Set(indices);
    for (let index = 0; index < graph.bondCount(); index++) {
      const { i, j, stereo } = graph.getBond(index);
      if (stereo !== "up" && stereo !== "down") continue;
      if (!selected.has(i) || !selected.has(j)) continue;
      const wedge = new SetBondStereoCommand(
        graph,
        index,
        stereo === "up" ? "down" : "up",
      );
      wedge.do();
      this.wedges.push(wedge);
    }
  }

  undo(): void {
    this.before.forEach((atom, k) => {
      this.graph.setAtomInternal(this.indices[k], atom);
    });
    for (const wedge of this.wedges) wedge.undo();
    this.wedges.length = 0;
  }
}
