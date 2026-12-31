import {
  assignKekuleBondOrders,
  fillAtomicNumbers,
  readSdf,
} from "@molcrafts/molvis-core/molrs";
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
    // readSdf accepts EOF after the bond block. Only a terminator beyond
    // the three free-text header lines can complete the first record.
    const body = text.replace(/^(?:[^\n]*\n){3}/, "");
    const marker = /^(M {2}END|[$]{4})[ \t]*$/m.exec(body);
    if (marker?.[1] !== "M  END") {
      throw new Error("Incomplete molecule. Expected M  END.");
    }
    const frame = readSdf(text);
    try {
      // MDL type 4 marks aromatic bonds without assigning a Kekulé phase.
      const bonds = frame.has("bonds") ? frame.get("bonds") : undefined;
      if (
        bonds?.has("bond_type") &&
        (bonds.view("bond_type") as BigUint64Array).includes(4n)
      ) {
        fillAtomicNumbers(frame);
        assignKekuleBondOrders(frame);
      }
      const graph = new MoleculeGraph();
      graph.fromFrame(frame);
      if (!graph.atomCount()) throw new Error("The molecule has no atoms.");
      data = { ...graph.getMoleculeData(), annotations: [] };
    } finally {
      frame.free();
    }
    if (/^[$]{4}[ \t]*$\s*\S/m.test(body)) {
      notice = `Opened only the first record of ${name}.`;
    }
  } else {
    data = JSON.parse(text) as SketchDocument;
  }
  board.updateSketchDocument(data);
  board.fitToView();
  return notice;
}
