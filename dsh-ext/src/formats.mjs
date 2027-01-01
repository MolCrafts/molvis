/**
 * File suffixes MolVis opens, by the format token `<molvis-viewer format>` takes.
 *
 * This table is the one place the plugin names formats. `client/client.js`
 * carries a copy because a DSH client entry is one self-contained script;
 * `tests/client.test.mjs` fails when the two differ.
 */
export const FORMATS = {
  pdb: ["pdb", "ent"],
  xyz: ["xyz", "extxyz", "exyz"],
  cif: ["cif", "mmcif"],
  lammps: ["data", "lmp", "lammpsdata"],
  "lammps-dump": ["dump", "lammpstrj", "lmptrj", "lammpsdump"],
  sdf: ["sdf", "mol"],
  mol2: ["mol2"],
  gro: ["gro"],
  poscar: ["poscar", "contcar", "vasp"],
  cube: ["cube", "cub"],
  chgcar: ["chgcar"],
  dcd: ["dcd"],
  trr: ["trr"],
  xtc: ["xtc"],
};

/** Formats whose bytes are not text: DSH offers no plain-text view for them. */
export const BINARY_FORMATS = ["dcd", "trr", "xtc"];
