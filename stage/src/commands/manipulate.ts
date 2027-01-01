import type { MolvisApp } from "../app";
import { EditPoolPositions, ScenePaintTick } from "../edit_pool_positions";
import type { Vec3 } from "../mode/selection_transform";
import { Command } from "./base";

/** A finished manipulation, keyed by scene atom ID regardless of later picks. */
export class ManipulateCommand extends Command<void> {
  // The live preview already wrote and painted the final coordinates.
  private applied = true;

  constructor(
    app: MolvisApp,
    private readonly before: ReadonlyMap<number, Vec3>,
    private readonly after: ReadonlyMap<number, Vec3>,
    private readonly onReplay: (undo: boolean) => void,
    private readonly beforeReplay: () => void = () => {},
  ) {
    super(app);
  }

  do(): void {
    if (this.applied) return;
    this.restore(this.after);
    this.applied = true;
    this.onReplay(false);
  }

  undo(): void {
    this.restore(this.before);
    this.applied = false;
    this.onReplay(true);
  }

  private restore(snapshot: ReadonlyMap<number, Vec3>): void {
    this.beforeReplay();
    const { sceneIndex, highlighter } = this.app.primary;
    const positions = new EditPoolPositions(sceneIndex, this.app.styleManager);
    for (const [id, p] of snapshot) {
      positions.writeAtom(id, p.x, p.y, p.z);
    }
    positions.refreshBondsAround(snapshot.keys());
    new ScenePaintTick(this.app.artist, sceneIndex, highlighter).flush();
  }
}
