import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { AnalysisTrajectorySource } from "../analysis/trajectory_runner";
import type { MolecularObject } from "../scene/molecular_object";

/**
 * An object's frames as its pipeline computes them: each read evaluates the
 * pipeline at that index without presenting it. What analysis runs on, so a
 * measurement sees the atoms the canvas shows — deleted, unwrapped, smoothed
 * or retyped by the modifiers — rather than the raw file.
 *
 * Frames stay owned by the pipeline and its sources; read them, never free
 * them.
 */
export class PipelineTrajectory implements AnalysisTrajectorySource {
  constructor(
    private readonly object: MolecularObject,
    private readonly signal?: AbortSignal,
  ) {}

  get length(): number | null {
    return this.object.system.trajectory.length;
  }

  get indexedLength(): number {
    return this.object.system.trajectory.indexedLength;
  }

  get indexComplete(): boolean {
    return this.object.system.trajectory.indexComplete;
  }

  async frame(index: number): Promise<Frame> {
    const { frame } = await this.object.pipeline.evaluate(
      index,
      this.object,
      this.signal,
    );
    return frame;
  }
}

/**
 * The pipeline attribute `key` (`<step id>.<name>`) at each of `frames`, or
 * `null` where that frame publishes no number under it.
 */
export async function evaluateSeries(
  object: MolecularObject,
  key: string,
  frames: readonly number[],
  signal?: AbortSignal,
): Promise<(number | null)[]> {
  const values: (number | null)[] = [];
  for (const index of frames) {
    const { outputs } = await object.pipeline.evaluate(index, object, signal);
    const value = outputs.attributes.get(key);
    values.push(typeof value === "number" ? value : null);
  }
  return values;
}
