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
    // Check the actual order before Sketch clamps it. Bond type 4 is aromatic.
    if (frame.has("bonds")) {
      const orders = frame.get("bonds").view("bond_number") as BigUint64Array;
      if (orders.some((order) => order > 3n))
        throw new Error("Sketch cannot draw bond orders above three.");
    }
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
  // The MolRS writer can emit multi-digit charges that its reader rejects.
  if (atoms.some((atom) => Math.abs(atom.charge ?? 0) > 9))
    throw new Error("SMILES formal charges must be between -9 and +9.");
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
    const block = frame.get("atoms");
    const numbers = block.view("atomic_number") as BigUint64Array;
    const ids = numbers.map((z, i) =>
      i < data.atoms.length && z === 1n ? BigInt(i + 1) : 0n,
    );
    if (ids.some(Boolean)) block.set("atom_map", ids);
    ir = SmilesIr.fromFrame(frame);
    return ir.toString();
  } finally {
    ir?.free();
    frame.free();
  }
}
