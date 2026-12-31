/** A protein's backbone as the cartoon draws it: residues grouped by chain. */

export interface BackboneAtom {
  x: number;
  y: number;
  z: number;
  atomName: string; // "CA", "C", "N", "O"
  resName: string;
  chainId: string;
  resSeq: number;
}

export type SecondaryStructureType = "helix" | "sheet" | "coil";

export interface Residue {
  resName: string;
  resSeq: number;
  chainId: string;
  ca: BackboneAtom | undefined;
  c: BackboneAtom | undefined;
  n: BackboneAtom | undefined;
  o: BackboneAtom | undefined;
  /**
   * The DSSP letter the residue's file states (molrs `secondary_structure`,
   * `""` for a residue outside every stated range); absent when the file
   * states no secondary structure.
   */
  stated?: string;
  ss: SecondaryStructureType;
}

export interface ChainTrace {
  chainId: string;
  residues: Residue[];
}
