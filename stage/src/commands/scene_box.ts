import type { Box } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../app";
import { shouldDrawBox } from "../io/box_presence";
import { DrawBoxModifier, frameWithBox } from "../pipeline/draw_box";
import { Command } from "./base";

/**
 * Make `box` the scene's simulation cell; `undefined` removes the cell.
 *
 * The scene's cell is the box of the current HEAD frame (`system.frame.box`):
 * the one the pipeline's Simulation cell draws, Wrap PBC and bond minimum
 * image read, and `commitScene` carries into the saved frame. The command
 * swaps HEAD for a frame with the same blocks and the new cell — never the
 * blocks themselves, so it composes with atom edits on either side of it —
 * and shows the cell at once, without a pipeline run (which would not see
 * the uncommitted edit pool).
 *
 * Undo restores the cell HEAD had when the command first ran; redo reapplies
 * the new one. Until `commitScene` the change is pending like an atom edit:
 * `discardScene` puts back the cell of the last commit
 * ({@link restoreCommittedSceneBox}). The command owns copies of both
 * boxes; the caller keeps its own `box`.
 */
export class SetSceneBoxCommand extends Command<void> {
  private readonly next: Box | undefined;
  private previous: Box | undefined;
  private capturedPrevious = false;

  constructor(app: MolvisApp, box: Box | undefined) {
    super(app);
    this.next = box?.clone();
  }

  do(): void {
    if (!this.capturedPrevious) {
      // The getter hands back an owned copy.
      this.previous = this.app.system.frame.box;
      this.capturedPrevious = true;
    }
    applySceneBox(this.app, this.next);
  }

  undo(): Command {
    applySceneBox(this.app, this.previous);
    return this;
  }
}

function applySceneBox(app: MolvisApp, box: Box | undefined): void {
  notePendingSceneBox(app);
  const head = app.system.frame;
  app.system.updateCurrentFrame(frameWithBox(head, box?.clone()));
  showSceneBox(app, box);
}

/**
 * The cell HEAD had before the first uncommitted scene-cell change, per
 * app. A scene-cell change writes HEAD at once (the edit pool has no cell),
 * so without this a discard could not tell the committed cell from the
 * pending one. Tied to the trajectory and frame it was taken on: a scene
 * replaced since (a load, a reset) makes it stale.
 */
interface CommittedSceneBox {
  readonly trajectory: MolvisApp["system"]["trajectory"];
  readonly index: number;
  /** Owned copy; `undefined` when HEAD had no cell. */
  readonly box: Box | undefined;
}

const committedSceneBoxes = new WeakMap<MolvisApp, CommittedSceneBox>();

/** A cell edit (including removal) can change HEAD without redrawing atoms. */
export function hasPendingSceneBox(app: MolvisApp): boolean {
  const known = committedSceneBoxes.get(app);
  if (!known) return false;
  const trajectory = app.system.trajectory;
  return (
    known.trajectory === trajectory && known.index === trajectory.currentIndex
  );
}

/** Remember HEAD's cell before the first change since the last commit. */
function notePendingSceneBox(app: MolvisApp): void {
  if (hasPendingSceneBox(app)) return;
  const trajectory = app.system.trajectory;
  const index = trajectory.currentIndex;
  committedSceneBoxes.get(app)?.box?.free();
  // The getter hands back an owned copy.
  committedSceneBoxes.set(app, {
    trajectory,
    index,
    box: app.system.frame.box,
  });
}

/**
 * The scene's cell is committed (`commitScene`): later discards keep it.
 */
export function commitSceneBox(app: MolvisApp): void {
  committedSceneBoxes.get(app)?.box?.free();
  committedSceneBoxes.delete(app);
}

/**
 * Put back the cell HEAD had at the last commit, when a scene-cell change
 * (draw_box, a boxed placement, their undo/redo) has been made since —
 * `discardScene` drops the commands that could undo it. Only rewrites HEAD;
 * the caller's redraw shows it. Returns whether HEAD changed.
 */
export function restoreCommittedSceneBox(app: MolvisApp): boolean {
  const known = committedSceneBoxes.get(app);
  if (!known) return false;
  const current = hasPendingSceneBox(app);
  committedSceneBoxes.delete(app);
  if (current) {
    app.system.updateCurrentFrame(frameWithBox(app.system.frame, known.box));
    return true;
  }
  known.box?.free();
  return false;
}

/**
 * Draw `box` as the Simulation cell would on its next run: not while the
 * user has the cell switched off, and not over a manual lattice, which the
 * cell writes onto the frame ahead of the frame's own box.
 */
function showSceneBox(app: MolvisApp, box: Box | undefined): void {
  const cell = app.modifierPipeline
    .modifiers()
    .find((m): m is DrawBoxModifier => m instanceof DrawBoxModifier);
  if (cell && (!cell.enabled || cell.providesFrameBox)) return;
  if (!app.styleManager.getShowBox()) return;
  // The cell draws it in its own edge style (thickness, colour) and
  // remembers it, so its next position-only run compares against this.
  if (cell) cell.drawOutsidePipeline(app.primary, box);
  else app.artist.drawBox(shouldDrawBox(box) ? box : undefined);
}
