import {
  type Frame,
  type TimeCorrelation,
  Msd as WasmMSD,
} from "@molcrafts/molvis-core/molrs";
import { MSD_ANALYSIS_ID } from "./analysis_ids";
import { TrajectoryInputs } from "./compute_inputs";
import { getAnalysisDefinition } from "./registry";

export interface MsdFrameResult {
  /** System-average MSD in angstrom^2. */
  mean: number;
  /** Per-particle squared displacements in angstrom^2. */
  perParticle: Float32Array;
}

export interface MsdResult {
  /** Per-frame MSD results (index 0 = reference frame, always ~0). */
  frames: MsdFrameResult[];
  /** Number of frames processed. */
  count: number;
}

/**
 * Streaming MSD (Mean Squared Displacement) analyzer.
 *
 * Feed frames sequentially — the first frame becomes the reference. Each feed
 * copies the selected positions and optional cell. {@link MsdAnalyzer.result}
 * passes those frame records to molrs `Msd` to check for wrapping and runs it
 * with a single time origin (`origins: "first"`) and one channel per atom
 * (`reduction: "per_item"`), so lag `t` is exactly frame `t` against frame 0.
 *
 * @example
 * ```ts
 * const analyzer = new MsdAnalyzer();
 * for (const frame of trajectory) {
 *   analyzer.feed(frame);
 * }
 * const result = analyzer.result();
 * analyzer.dispose();
 * ```
 */
export class MsdAnalyzer {
  private readonly inputs: TrajectoryInputs;

  constructor() {
    const definition = getAnalysisDefinition(MSD_ANALYSIS_ID);
    if (!definition)
      throw new Error("MSD is missing from the analysis catalog");
    this.inputs = new TrajectoryInputs(definition);
  }

  /**
   * Feed a frame. First frame becomes reference.
   *
   * @throws Error when the frame has no atom coordinates, or when it holds a
   *   different number of (selected) atoms than the frames before it
   */
  feed(frame: Frame, atomIndices?: readonly number[]): void {
    this.inputs.feed(frame, atomIndices);
  }

  /** Number of frames fed so far. */
  get count(): number {
    return this.inputs.count;
  }

  /** @throws Error if molrs detects wrapped positions in the trajectory. */
  result(): MsdResult {
    const nFrames = this.count;
    const nAtoms = this.inputs.atomCount;
    if (nFrames === 0) return { frames: [], count: 0 };
    if (nFrames === 1) {
      return {
        frames: [{ mean: 0, perParticle: new Float32Array(nAtoms) }],
        count: 1,
      };
    }

    const msd = new WasmMSD(nFrames - 1, "first", "per_item");
    let series: TimeCorrelation | null = null;
    try {
      series = this.inputs.compute(msd, { dt: 1 });
      const { values } = series.toJSON() as {
        values: { dim: number[]; data: number[] };
      };
      const frames: MsdFrameResult[] = Array.from(
        { length: nFrames },
        (_, t) => {
          const perParticle = Float32Array.from(
            values.data.slice(t * nAtoms, (t + 1) * nAtoms),
          );
          let sum = 0;
          for (let i = 0; i < nAtoms; i++) sum += values.data[t * nAtoms + i];
          return { mean: nAtoms > 0 ? sum / nAtoms : 0, perParticle };
        },
      );
      return { frames, count: frames.length };
    } finally {
      series?.free();
      msd.free();
    }
  }

  /** Reset analyzer (clear reference and results). */
  reset(): void {
    this.inputs.reset();
  }

  /** Release what the analyzer holds. It owns no WASM memory between calls. */
  dispose(): void {
    this.reset();
  }
}

/**
 * Compute MSD for an array of frames (convenience wrapper).
 *
 * @param frames - Array of frames. frames[0] is the reference.
 * @returns MSD result with per-frame mean and per-particle values.
 */
export function computeMsd(
  frames: Frame[],
  atomIndicesByFrame?: readonly (readonly number[] | undefined)[],
): MsdResult | null {
  if (frames.length < 2) return null;

  const analyzer = new MsdAnalyzer();
  try {
    for (let i = 0; i < frames.length; i++) {
      analyzer.feed(frames[i], atomIndicesByFrame?.[i]);
    }
    return analyzer.result();
  } finally {
    analyzer.dispose();
  }
}
