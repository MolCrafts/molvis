import { Frame, readInpcrd, readPrmtop } from "@molcrafts/molvis-core/molrs";
import { hasPresentBox } from "./box_presence";

/** Read an AMBER topology, refusing one that was cut off. */
export function readAmberTopology(content: string): Frame {
  const frame = readPrmtop(content);
  try {
    validatePrmtop(frame, content);
  } catch (error) {
    frame.free();
    throw error;
  }
  return frame;
}

/** Read an ASCII AMBER restart (coordinates, optional velocities and cell). */
export function readAmberRestart(content: string): Frame {
  const frame = decodeRestart(content);
  // MolRS generates ATM1, ATM2, … for this coordinate-only format.
  // A later single-frame source would overwrite the prmtop names.
  const atoms = frame.get("atoms");
  if (atoms.has("name")) atoms.renameColumn("name", "inpcrd_name");
  return frame;
}

function validatePrmtop(frame: Frame, content: string): void {
  // Sections cut off at a record boundary can still parse. Compare the
  // decoded data with the counts and flags MolRS retained from POINTERS.
  for (const key of ["atoms", "bonds", "angles", "dihedrals"]) {
    const expected = frame.getMeta(`n_${key}`);
    const rows = frame.has(key) ? frame.get(key).nRows : 0;
    if (typeof expected === "bigint" && rows < expected) {
      throw new Error(
        `Truncated topology: expected ${expected} ${key}, got ${rows}.`,
      );
    }
  }
  const residues = frame.getMeta("NRES");
  if (typeof residues === "bigint" && residues > 0n) {
    // With one residue, MolRS returns all-zero IDs even if the sole
    // pointer is absent. Require the explicit first atom (one-based).
    const firstResiduePointer =
      /^[ \t]*%FLAG[ \t]+RESIDUE_POINTER\s+(?:%(?:FORMAT|COMMENT)[^\n]*\n\s*)*\+?0*1(?:\s|$)/m;
    if (residues === 1n && !firstResiduePointer.test(content)) {
      throw new Error("Truncated topology: missing first residue pointer.");
    }
    const atoms = frame.get("atoms");
    // MolRS expands residue pointers to zero-based IDs in atom order.
    if (
      !atoms.has("res_name") ||
      !atoms.has("res_id") ||
      (atoms.view("res_id") as BigUint64Array).at(-1) !== residues - 1n
    ) {
      throw new Error(`Truncated topology: expected ${residues} residues.`);
    }
  }
  const periodic = frame.getMeta("IFBOX");
  if (
    typeof periodic === "bigint" &&
    periodic > 0n &&
    !hasPresentBox(frame.box)
  ) {
    throw new Error("Truncated topology: missing periodic box.");
  }
}

function decodeRestart(content: string): Frame {
  if (content.includes("\0")) {
    throw new Error(
      "Expected an ASCII restart. Binary NetCDF restarts are unsupported.",
    );
  }

  // MolRS uses the time field as a velocity flag. AMBER permits either
  // independently. Each coordinate or velocity record holds two atoms,
  // and an optional cell occupies one final record.
  const [title, header] = content.split("\n", 2);
  if (!header) return readInpcrd(content);
  const [count, time] = header.trim().split(/\s+/);
  const atomCount = Number(count);
  if (
    !Number.isSafeInteger(atomCount) ||
    atomCount < 1 ||
    (time && !Number.isFinite(Number(time)))
  ) {
    return readInpcrd(content);
  }
  const coordinateRows = Math.ceil(atomCount / 2);
  const text = content.trimEnd();
  const extraRows = (text.match(/\n/g)?.length ?? 0) - 1 - coordinateRows;
  const body = content.slice(title.length + header.length + 2);

  if (time && extraRows === 1) {
    const last = text.slice(text.lastIndexOf("\n") + 1);
    // Velocities require one triple per atom. Allow packed F12.7 fields
    // as well as whitespace-separated values. MolRS validates cell size.
    const packed = last.length % 12 === 0 ? last.length / 12 : 0;
    const fields = Math.max(packed, last.trim().split(/\s+/).length);
    if (coordinateRows > 1 || fields !== 3 * atomCount) {
      const frame = readInpcrd(`${title}\n${count}\n${body}`);
      frame.setMeta("time", Number(time));
      return frame;
    }
  }
  if (
    !time &&
    (extraRows === coordinateRows + 1 ||
      (coordinateRows > 1 && extraRows === coordinateRows))
  ) {
    // Give the native decoder its velocity hint, but don't expose a
    // synthetic timestamp on the returned frame.
    const decoded = readInpcrd(`${title}\n${count} 0.0\n${body}`);
    try {
      const frame = new Frame();
      frame.set("atoms", decoded.get("atoms"));
      frame.box = decoded.box;
      for (const key of decoded.metaKeys()) {
        if (key === "time") continue;
        const value = decoded.getMeta(key);
        if (value !== undefined) frame.setMeta(key, value);
      }
      return frame;
    } finally {
      decoded.free();
    }
  }
  return readInpcrd(content);
}
