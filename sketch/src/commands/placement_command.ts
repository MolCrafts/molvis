import type { MoleculeGraph } from "../molecule_graph";
import { SketchCommand } from "../sketch_command";
import type { MoleculeData } from "../types";

/** A placement can add several atoms before the final bond is validated. */
export abstract class PlacementCommand extends SketchCommand {
  private before: MoleculeData | null = null;

  constructor(protected readonly graph: MoleculeGraph) {
    super();
  }

  protected abstract place(): void;

  do(): void {
    this.before = this.graph.getMoleculeData();
    try {
      this.place();
    } catch (error) {
      try {
        this.undo();
      } catch (recovery) {
        throw new AggregateError(
          [error, recovery],
          "Sketch placement and recovery failed",
          { cause: error },
        );
      }
      throw error;
    }
  }

  undo(): void {
    if (!this.before) return;
    this.graph.replaceAll(this.before);
    this.before = null;
  }
}
