import { type MoleculeData, MoleculeGraph } from "@molcrafts/molvis-sketch";
import {
  Frame,
  fillAtomicNumbers,
  MemoryDataSource,
  type Molvis,
  primaryDataSource,
} from "@molcrafts/molvis-stage";
import type { MoleculeEndpoint } from "./sketch_stage_link";

/**
 * The most atoms a sketch takes from a scene. A drawing is a molecule; a
 * scene beyond this (a solvated box, a trajectory) is refused rather than
 * flattened into an unreadable drawing.
 */
export const SKETCH_ATOM_LIMIT = 500;

/**
 * The 3D side of a sketch link: the structure of a Stage's scene.
 *
 * A drawing replaces the one structure of the scene's primary source —
 * flat, in Å, with the hydrogens drawn — and the scene's pipeline runs
 * again, so the steps the user listed there (add hydrogens, generate a
 * conformer, optimize) turn every drawing into the 3D structure on the
 * canvas. A scene with no source gets a memory source named "Sketch"; a
 * multi-frame trajectory is refused.
 *
 * A read takes the source's structure, before the pipeline: what the
 * drawing describes, not the steps' output (the hydrogens a step added are
 * not drawn back). An edit made in 3D reaches the drawing once committed to
 * the source; the colors, labels and ports already drawn are kept.
 */
export class StageEndpoint implements MoleculeEndpoint {
  /** Whether a write has framed the camera on the drawing yet. */
  private framed = false;

  constructor(
    private readonly app: Molvis,
    private readonly drawing: () => MoleculeData,
  ) {}

  async read(): Promise<MoleculeData> {
    const source = primaryDataSource(this.app.modifierPipeline);
    if (!source) return { atoms: [], bonds: [] };
    const frame = await source.getFrame(
      this.app.system.trajectory.currentIndex,
    );
    const atoms = frame.has("atoms") ? frame.get("atoms").nRows : 0;
    if (atoms > SKETCH_ATOM_LIMIT) {
      throw new Error(
        `The 3D scene has ${atoms.toLocaleString()} atoms; a sketch shows molecules of up to ${SKETCH_ATOM_LIMIT}.`,
      );
    }
    const graph = new MoleculeGraph();
    graph.fromFrame(frame);
    const fresh = graph.getMoleculeData();
    // Rows of the source are the drawing's rows as last written.
    return withDepiction(
      fresh,
      this.drawing(),
      fresh.atoms.map((_, row) => row),
    );
  }

  async write(data: MoleculeData): Promise<void> {
    const graph = new MoleculeGraph();
    graph.loadMoleculeData(data);
    const frame = graph.toFrame({ Frame, fillAtomicNumbers });
    const source = primaryDataSource(this.app.modifierPipeline);
    if (!source) {
      await this.app.addDataSource(
        new MemoryDataSource(frame, {
          sourceType: "backend",
          filename: "Sketch",
        }),
      );
    } else if (source.frameCount !== 1) {
      frame.free();
      throw new Error(
        `The 3D scene is a trajectory of ${source.frameCount.toLocaleString()} frames; a drawing replaces a single structure only.`,
      );
    } else {
      // The source's one structure is replaced in place, so the pipeline's
      // steps stay listed and apply to the drawing.
      if (this.app.system.trajectory === source.trajectory) {
        this.app.system.updateCurrentFrame(frame);
      } else {
        source.trajectory.replaceFrame(0, frame);
      }
      await source.preload(0);
      await this.app.applyPipeline({ fullRebuild: true });
    }
    // The first drawing replaces whatever the camera framed; later edits
    // keep the user's view.
    if (!this.framed) {
      this.app.world.fit();
      this.framed = true;
    }
  }

  /**
   * The source changed: a commit of 3D edits, a structure loaded or sent by
   * a controller. Steps added to the pipeline and their output are not
   * changes of the structure the drawing describes.
   */
  subscribe(listener: () => void): () => void {
    const offFrame = this.app.events.on("frame-change", listener);
    const offTrajectory = this.app.events.on("trajectory-change", listener);
    return () => {
      offFrame();
      offTrajectory();
    };
  }
}

/**
 * `fresh`, read from the scene, with the colors, labels, ports and drawn
 * hydrogens of the atoms and bonds `drawn` already had: `previousRows[k]` is
 * the drawn row of fresh atom `k`, or -1 for an atom new to the drawing.
 * Coordinates are the fresh layout's throughout: mixing old survivor x/y
 * with freshly laid-out additions can create long crossing bonds.
 */
function withDepiction(
  fresh: MoleculeData,
  drawn: MoleculeData,
  previousRows: number[],
): MoleculeData {
  const atoms = fresh.atoms.map((atom, index) => {
    const original = drawn.atoms[previousRows[index]];
    if (!original) return atom;
    return {
      ...atom,
      color: original.color,
      label: original.label,
      port: original.port,
      hydrogens:
        original.element === atom.element &&
        (original.charge ?? 0) === (atom.charge ?? 0)
          ? original.hydrogens
          : atom.hydrogens,
    };
  });
  const bonds = fresh.bonds.map((bond) => {
    const i = previousRows[bond.i];
    const j = previousRows[bond.j];
    const original = drawn.bonds.find(
      (candidate) =>
        candidate.order === bond.order &&
        ((candidate.i === i && candidate.j === j) ||
          (candidate.i === j && candidate.j === i)),
    );
    return original
      ? {
          ...bond,
          i: i === original.i ? bond.i : bond.j,
          j: i === original.i ? bond.j : bond.i,
          stereo: original.stereo,
          color: original.color,
        }
      : bond;
  });
  return { atoms, bonds };
}
