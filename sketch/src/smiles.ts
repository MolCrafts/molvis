import { toDomainUint } from "@molcrafts/molvis-core";
import {
  assignKekuleBondOrders,
  type Frame,
  SmilesIr,
  Topology,
} from "@molcrafts/molvis-core/molrs";
import { MoleculeGraph } from "./molecule_graph";
import type { MoleculeData } from "./types";

/** Finish parsing, bond localization and layout before touching the board. */
export function parseSmiles(text: string): MoleculeData {
  const smiles = text.trim();
  if (!smiles) throw new Error("Enter a SMILES string.");
  const graph = new MoleculeGraph();
  let ir: SmilesIr | undefined;
  let frame: Frame | undefined;
  try {
    ir = SmilesIr.parse(smiles);
    frame = ir.toFrame();
    assignKekuleBondOrders(frame);
    graph.fromFrame(frame);
    if (!graph.atomCount()) throw new Error("SMILES contains no atoms.");
    return graph.getMoleculeData();
  } catch (error) {
    throw error instanceof Error ? error : new Error(String(error));
  } finally {
    frame?.free();
    ir?.free();
  }
}

/** MolRS writes one connected molecule per call. Keep each component's local indices. */
export function writeSmiles({ atoms, bonds }: MoleculeData): string {
  if (!atoms.length) return "";
  const topology = new Topology(atoms.length);
  try {
    topology.addBonds(Uint32Array.from(bonds.flatMap(({ i, j }) => [i, j])));
    const labels = topology.connectedComponents();
    const parts = Array.from(
      { length: topology.nComponents },
      (): MoleculeData => ({ atoms: [], bonds: [] }),
    );
    const local = atoms.map(
      (atom, index) => parts[labels[index]].atoms.push(atom) - 1,
    );
    for (const { i, j, order } of bonds) {
      parts[labels[i]].bonds.push({ i: local[i], j: local[j], order });
    }
    return parts.map(writeComponent).join(".");
  } finally {
    topology.free();
  }
}

function writeComponent(data: MoleculeData): string {
  // A dense h_count column turns unspecified counts into explicit zeroes
  // (C[NH3+] would become [C][NH3+]). Let MolRS fold only the label Hs.
  const atoms = data.atoms.map(({ hydrogens, ...atom }) => atom);
  const bonds = [...data.bonds];
  for (const [i, { hydrogens = 0 }] of data.atoms.entries()) {
    if (hydrogens > 9)
      throw new Error("SMILES hydrogen counts must be a single digit.");
    for (let h = 0; h < hydrogens; h++) {
      bonds.push({ i, j: atoms.length, order: 1 });
      atoms.push({ element: "H", x: 0, y: 0 });
    }
  }
  const graph = new MoleculeGraph();
  graph.loadMoleculeData({ atoms, bonds });
  const frame = graph.toFrame();
  let ir: SmilesIr | undefined;
  try {
    // Mapped hydrogens stay separate vertices. The default writer omits map IDs.
    if (data.atoms.some((atom) => atom.element === "H")) {
      const ids = atoms.map((atom, i) =>
        i < data.atoms.length && atom.element === "H" ? i + 1 : 0,
      );
      frame.get("atoms").set("atom_map", toDomainUint(ids));
    }
    ir = SmilesIr.fromFrame(frame);
    return ir.toString();
  } finally {
    ir?.free();
    frame.free();
  }
}
