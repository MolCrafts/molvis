import type { MoleculeGraph } from "../molecule_graph";
import { SketchCommand } from "../sketch_command";
import type { MoleculeData } from "../types";

/** A placement can add several atoms before the final bond is validated. */
export abstract class PlacementCommand extends SketchCommand {
  private readonly snapshots: MoleculeData[] = [];

  constructor(protected readonly graph: MoleculeGraph) {
    super();
  }

  protected abstract place(): void;

  do(): void {
    const before = this.graph.getMoleculeData();
    try {
      this.place();
    } catch (error) {
      try {
        this.graph.replaceAll(before);
      } catch (recovery) {
        throw new AggregateError(
          [error, recovery],
          "Sketch placement and recovery failed",
          { cause: error },
        );
      }
      throw error;
    }
    this.snapshots.push(before);
  }

  undo(): void {
    const before = this.snapshots.at(-1);
    if (!before) return;
    this.graph.replaceAll(before);
    this.snapshots.pop();
  }
}
