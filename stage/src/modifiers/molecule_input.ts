import { Frame, fillAtomicNumbers } from "@molcrafts/molvis-core/molrs";

/**
 * `frame` as the molrs molecule operations read it, which take species from
 * `atoms.atomic_number` only: `frame` itself when it has that column, else a
 * copy of its blocks and cell with the column filled from `atoms.element`.
 * The pipeline's input is never written to.
 *
 * @throws Error when the frame has no atoms, or an element symbol is unknown
 */
export function withAtomicNumbers(frame: Frame): Frame {
  if (!frame.has("atoms")) throw new Error("The frame has no atoms");
  if (frame.get("atoms").has("atomic_number")) return frame;
  const copy = new Frame();
  for (const name of frame.keys()) copy.set(name, frame.get(name));
  const box = frame.box;
  if (box) copy.box = box;
  fillAtomicNumbers(copy);
  return copy;
}

/** Whether `frame` holds at least one atom. */
export function hasAtoms(frame: Frame): boolean {
  return frame.has("atoms") && frame.get("atoms").nRows > 0;
}
