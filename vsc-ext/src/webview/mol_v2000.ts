/** V2000 connection tables for Sketch Quick look. No engine runtime needed. */
export type MolAtom2D = {
  element: string;
  x: number;
  y: number;
  charge?: number;
};

export type MolBond2D = {
  i: number;
  j: number;
  order: number;
  stereo?: "none" | "up" | "down";
};

export type MolMoleculeData = {
  atoms: MolAtom2D[];
  bonds: MolBond2D[];
};

// Counts and bond rows start with two right-aligned I3 fields. Keep blank
// columns in fixed records so a missing order cannot shift stereo into it.
function integerFields(line: string): string[] {
  if (/^(?: {2}\d| \d\d|\d{3}| {3}){2}(?= |$|\d{3})/.test(line)) {
    return (line.trimEnd().match(/.{1,3}/g) ?? []).map((field) => field.trim());
  }
  // Some writers omit padding entirely.
  return line.trim().split(/\s+/);
}

function readAtom(line: string): MolAtom2D | null {
  // F10.4 x/y/z, one space, A3 symbol, I2 mass difference, I3 charge code.
  const fixed = line[30] === " " && !/\s/.test(line.slice(0, 10).trim());
  const [x, y, z, element, , code = ""] = fixed
    ? [
        line.slice(0, 10),
        line.slice(10, 20),
        line.slice(20, 30),
        line.slice(31, 34),
        line.slice(34, 36),
        line.slice(36, 39),
      ].map((s) => s.trim())
    : line.trim().split(/\s+/);
  if (
    !element ||
    ![x, y, z].every((value) => value && Number.isFinite(Number(value)))
  )
    return null;
  if (!/^[0-7]?$/.test(code)) return null;
  const atom: MolAtom2D = { element, x: Number(x), y: Number(y) };
  // Codes 1..7 count down from +3 to -3. Code 4 is a neutral doublet.
  if (Number(code) && code !== "4") atom.charge = 4 - Number(code);
  return atom;
}

/** Read the first MOL/SDF record. Unrecognized formats return null quietly. */
export function tryParseMolV2000(
  text: string,
  onInvalid: ((reason: string) => void) | undefined = undefined,
): MolMoleculeData | null {
  const invalid = (reason: string): null => {
    onInvalid?.(reason);
    return null;
  };
  const [record] = text.split(/^\$\$\$\$\s*$/m, 1);
  const lines = record.split(/\r\n?|\n/);
  let countsIdx = -1;
  for (let i = 0; i < Math.min(lines.length, 10); i++) {
    const line = lines[i];
    if (!/^\s*\d/.test(line)) continue;
    if (line.includes("V3000")) return null;
    if (line.includes("V2000") || (i >= 3 && /^\s*\d+\s+\d+\b/.test(line))) {
      countsIdx = i;
      break;
    }
  }
  if (countsIdx < 0) return null;
  const [atomCount, bondCount] = integerFields(lines[countsIdx]);
  const nAtoms = Number(atomCount);
  const nBonds = Number(bondCount);
  if (
    !/^\d+$/.test(atomCount) ||
    !/^\d+$/.test(bondCount) ||
    nAtoms <= 0 ||
    nAtoms > 10_000 ||
    nBonds > 50_000
  ) {
    return invalid("Invalid atom or bond count");
  }

  const atoms: MolAtom2D[] = [];
  let row = countsIdx + 1;
  for (let i = 0; i < nAtoms; i++) {
    const atom = readAtom(lines[row++] ?? "");
    if (!atom) return invalid(`Invalid atom ${i + 1}`);
    atoms.push(atom);
  }

  const bonds: MolBond2D[] = [];
  const seen = new Set<string>();
  for (let b = 1; b <= nBonds; b++) {
    const fields = integerFields(lines[row++] ?? "");
    if (
      fields.length < 3 ||
      fields.length > 7 ||
      fields.some((value, i) => (i < 3 || value !== "") && !/^\d+$/.test(value))
    ) {
      return invalid(`Malformed bond ${b}`);
    }
    const [start, end, order, stereo = 0] = fields.map(Number);
    if (
      start < 1 ||
      end < 1 ||
      start > nAtoms ||
      end > nAtoms ||
      start === end
    ) {
      return invalid(`Invalid endpoints for bond ${b}: ${start}, ${end}`);
    }
    const key = `${Math.min(start, end)}:${Math.max(start, end)}`;
    if (seen.has(key))
      return invalid(`Duplicate bond ${b} between atoms ${start} and ${end}`);
    seen.add(key);
    if (order < 1 || order > 3)
      return invalid(`Unsupported order ${order} for bond ${b}`);
    if (stereo !== 0 && (order !== 1 || (stereo !== 1 && stereo !== 6))) {
      return invalid(`Unsupported stereo ${stereo} for bond ${b}`);
    }
    // The first endpoint is the narrow end of the wedge.
    const bond: MolBond2D = { i: start - 1, j: end - 1, order };
    if (stereo) bond.stereo = stereo === 1 ? "up" : "down";
    bonds.push(bond);
  }

  let hasCharges = false;
  for (; row < lines.length; row++) {
    const line = lines[row];
    if (line.startsWith("M  END")) break;
    if (!line.startsWith("M  CHG")) continue;
    // The first M  CHG supersedes all atom-block charges, including on
    // atoms omitted from the property records. Later rows add more pairs.
    if (!hasCharges) {
      for (const atom of atoms) delete atom.charge;
      hasCharges = true;
    }
    const [count, ...pairs] = line.slice(6).trim().split(/\s+/).map(Number);
    if (!Number.isInteger(count) || count < 1 || count * 2 !== pairs.length)
      return invalid("Malformed M  CHG record");
    for (let i = 0; i < pairs.length; i += 2) {
      const atom = atoms[pairs[i] - 1];
      const charge = pairs[i + 1];
      if (!atom || !Number.isSafeInteger(charge))
        return invalid("Invalid M  CHG atom or charge");
      atom.charge = charge;
    }
  }
  return { atoms, bonds };
}
