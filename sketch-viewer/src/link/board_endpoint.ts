import type { MoleculeData, SketchBoard } from "@molcrafts/molvis-sketch";
import type { MoleculeEndpoint } from "./sketch_stage_link";

/** The 2D side of a sketch link: the molecule on a sketch board. */
export class BoardEndpoint implements MoleculeEndpoint {
  constructor(private readonly board: SketchBoard) {}

  read(): MoleculeData {
    return this.board.getMoleculeData();
  }

  write(data: MoleculeData): void {
    this.board.updateMoleculeData(data);
    this.board.fitToView();
  }

  subscribe(listener: () => void): () => void {
    return this.board.subscribe(listener);
  }
}
