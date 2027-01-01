import type { Frame } from "@molcrafts/molvis-core/molrs";
import {
  frameWithCoords,
  readAtomCoords,
  stepUnwrap,
  type UnwrapState,
} from "../coords";
import { toIoError } from "../io/load_error";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { ModifierSchema } from "../pipeline/param_schema";
import type { PipelineContext } from "../pipeline/types";
import { yieldToUi } from "../utils/yield_ui";

/**
 * OVITO-style **Unwrap trajectories**: remove PBC jumps by replaying the
 * minimum-image step between successive upstream frames from frame 0. Only
 * the last presented frame is kept, as the start of the next replay.
 *
 * Core step logic lives in {@link stepUnwrap}. Unwrapping is an Add-menu
 * modifier only — not part of the system wrap gate.
 */
export class UnwrapTrajectoriesModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "unwrap-trajectories";
  static readonly NAME = "Unwrap trajectories";

  private _moleculeAware = true;
  private _checkpoint: {
    state: UnwrapState;
    /** What the steps and sources before this one were. */
    upstreamKey: string;
    coordinateCounts: ReadonlyMap<string, number>;
  } | null = null;

  constructor(id = "unwrap-trajectories-default") {
    super(
      id,
      UnwrapTrajectoriesModifier.NAME,
      new Set([
        ModifierCapability.TransformsData,
        ModifierCapability.NeedsPeriodicCell,
      ]),
    );
  }

  readonly schema: ModifierSchema = {
    params: {
      moleculeAware: {
        kind: "boolean",
        label: "Molecule aware",
        description: "Place bonded atoms on one image in the first frame",
        default: true,
      },
    },
    io: {
      reads: ["atoms.x", "atoms.y", "atoms.z"],
      writes: ["atoms.x", "atoms.y", "atoms.z"],
      produces: [],
    },
  };

  get moleculeAware(): boolean {
    return this._moleculeAware;
  }
  set moleculeAware(v: boolean) {
    this.setMoleculeAware(v);
  }

  /** A different mode unwraps from scratch. */
  setMoleculeAware(v: boolean): void {
    if (v === this._moleculeAware) return;
    this._moleculeAware = v;
    this.resetState();
  }

  /** Forget the last frame, so the next one replays from frame 0. */
  resetState(): void {
    this._checkpoint = null;
  }

  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    const { pipeline, system } = context.object;
    const target = context.frameIndex ?? system.trajectory.currentIndex;
    const moleculeAware = this._moleculeAware;
    const upstreamKey = pipeline.upstreamKey(this, context.object);
    const checkpoint =
      this._checkpoint &&
      this._checkpoint.state.lastFrameIndex < target &&
      this._checkpoint.upstreamKey === upstreamKey
        ? this._checkpoint
        : null;
    let state = checkpoint?.state ?? null;

    // The topology may supply a cell but must never replace a missing
    // coordinate sample. Bond-only and property-only overlays stay valid.
    const sources = pipeline.sources().filter((s) => s.enabled);
    const dynamic = sources.filter(
      (s) =>
        sources.length > 1 &&
        s.frameCount > 1 &&
        (!s.contributedBlocks.length || s.contributedBlocks.includes("atoms")),
    );
    const coordinateCounts = new Map(checkpoint?.coordinateCounts);
    const checkSources = async (index: number) => {
      for (const source of dynamic) {
        const frame = await source.trajectory.frame(index);
        const count = readAtomCoords(frame)?.n ?? 0;
        const expected = coordinateCounts.get(source.id);
        if (expected !== undefined && count !== expected) {
          throw new Error(
            `source ${source.id} changed from ${expected} to ${count} atoms with coordinates`,
          );
        }
        coordinateCounts.set(source.id, count);
      }
    };

    let index = (state?.lastFrameIndex ?? -1) + 1;
    try {
      for (; index < target; index++) {
        await checkSources(index);
        const frame = await context.upstreamAt(index);
        state = stepUnwrap(frame, index, state, moleculeAware);
        if ((index + 1) % 32 === 0) await yieldToUi();
      }
      await checkSources(target);
      if (pipeline.upstreamKey(this, context.object) !== upstreamKey) {
        throw new Error("trajectory changed during replay");
      }
      const current = stepUnwrap(input, target, state, moleculeAware);
      const output = frameWithCoords(
        input,
        current.unwrappedX,
        current.unwrappedY,
        current.unwrappedZ,
      );
      if (!context.isReference && moleculeAware === this._moleculeAware) {
        this._checkpoint = { state: current, upstreamKey, coordinateCounts };
      }
      return output;
    } catch (error) {
      if (context.signal.aborted) throw error;
      throw toIoError(error, `Unwrap trajectories at frame ${index}`);
    }
  }
}
