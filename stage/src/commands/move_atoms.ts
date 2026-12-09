import type { Reversible } from "@molcrafts/molvis-core/command";
import type { EditPoolPositions, ScenePaintTick } from "../edit_pool_positions";
import type { Vec3 } from "../mode/selection_transform";

/**
 * A finished drag of edit-pool atoms: the positions before and after it.
 * The drag already moved them, so the first `do()` writes what is there;
 * undo writes the start positions back, redo the end ones.
 */
export class MoveAtomsCommand implements Reversible<void> {
  constructor(
    private readonly positions: EditPoolPositions,
    private readonly paint: ScenePaintTick,
    private readonly from: ReadonlyMap<number, Vec3>,
    private readonly to: ReadonlyMap<number, Vec3>,
  ) {}

  do(): void {
    this.write(this.to);
  }

  undo(): void {
    this.write(this.from);
  }

  /** A drag that ended where it began moved nothing. */
  isEmpty(): boolean {
    for (const [atomId, end] of this.to) {
      const start = this.from.get(atomId);
      if (!start || start.x !== end.x || start.y !== end.y || start.z !== end.z)
        return false;
    }
    return true;
  }

  private write(at: ReadonlyMap<number, Vec3>): void {
    for (const [atomId, p] of at)
      this.positions.writeAtom(atomId, p.x, p.y, p.z);
    this.positions.refreshBondsAround(at.keys());
    this.paint.flush();
  }
}
