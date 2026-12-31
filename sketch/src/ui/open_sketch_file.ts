import { readSdf } from "@molcrafts/molvis-core/molrs";
import type { SketchDocument } from "../annotations";
import type { SketchBoard } from "../board/sketch_board";
import { MoleculeGraph } from "../molecule_graph";

/** Apply the selected file as one edit and report any records left unopened. */
export function openSketchFile(
  board: SketchBoard,
  name: string,
  text: string,
): string | undefined {
  let data: SketchDocument;
  let notice: string | undefined;
  if (/\.(mol|sdf)$/i.test(name)) {
    // readSdf reads the first record but accepts EOF after the bond block.
    // Require its terminator before any SD separator, even for a bare MOL.
    const marker = /^(M {2}END|[$]{4})[ \t]*$/m.exec(text);
    if (marker?.[1] !== "M  END") {
      throw new Error("Incomplete molecule. Expected M  END.");
    }
    const frame = readSdf(text);
    try {
      const graph = new MoleculeGraph();
      graph.fromFrame(frame);
      if (!graph.atomCount()) throw new Error("The molecule has no atoms.");
      data = { ...graph.getMoleculeData(), annotations: [] };
    } finally {
      frame.free();
    }
    if (/^[$]{4}[ \t]*$\s*\S/m.test(text)) {
      notice = `Opened only the first record of ${name}.`;
    }
  } else {
    data = JSON.parse(text) as SketchDocument;
  }
  board.updateSketchDocument(data);
  board.fitToView();
  return notice;
}
