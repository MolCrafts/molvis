import type { Frame } from "@molcrafts/molvis-core/molrs";
import {
  frameWithCoords,
  readAtomCoords,
  stepUnwrap,
  type UnwrapState,
} from "../coords";
import { toIoError } from "../io/load_error";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import type { ProjectParams, ProjectParamsCarrier } from "../project/params";
import { yieldToUi } from "../utils/yield_ui";

/** Replay adjacent minimum-image steps, retaining just one checkpoint. */
export class UnwrapTrajectoriesModifier
  extends BaseModifier
  implements ProjectParamsCarrier
{
  static readonly NAME = "Unwrap trajectories";

  private _moleculeAware = true;
  private _checkpoint: {
    state: UnwrapState;
    history: symbol[];
    wrapEnabled: boolean;
    upstreamKey?: string;
    coordinateCounts: Map<string, number>;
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

  get moleculeAware(): boolean {
    return this._moleculeAware;
  }

  setMoleculeAware(v: boolean): void {
    if (this._moleculeAware !== v) this.resetState();
    this._moleculeAware = v;
  }

  resetState(): void {
    this._checkpoint = null;
  }

  toProjectParams(): ProjectParams {
    return { moleculeAware: this._moleculeAware };
  }

  fromProjectParams(params: ProjectParams): void {
    if (typeof params.moleculeAware === "boolean")
      this.setMoleculeAware(params.moleculeAware);
  }

  getCacheKey(): string {
    return `${super.getCacheKey()}:${this._moleculeAware}`;
  }

  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    const trajectory = context.app?.system?.trajectory;
    const target = context.frameIndex ?? trajectory?.currentIndex ?? 0;
    const pipeline = context.app?.modifierPipeline;
    const sources = pipeline?.sources().filter((s) => s.enabled) ?? [];
    const replay = sources.length
      ? pipeline.inputsBefore(this, context.app)
      : undefined;
    const wrapEnabled = pipeline?.wrapEnabled ?? false;
    const moleculeAware = this._moleculeAware;
    // A broadcast topology can supply IDs, bonds and the cell. Replay the
    // same composition and wrap gate as the destination, without any draws.
    const tracks = sources.length
      ? sources.map((s) => s.trajectory)
      : trajectory
        ? [trajectory]
        : [];
    const checkpoint = this._checkpoint;
    const history = tracks.map((t) => t.historyKey);
    let state =
      checkpoint &&
      checkpoint.state.lastFrameIndex < target &&
      checkpoint.wrapEnabled === wrapEnabled &&
      checkpoint.upstreamKey === replay?.key &&
      checkpoint.history.length === history.length &&
      history.every((key, i) => key === checkpoint.history[i])
        ? checkpoint.state
        : null;

    // The topology may supply a cell but must never replace a missing
    // coordinate sample. Bond-only and property-only overlays stay valid.
    const dynamic = sources.filter(
      (s) =>
        sources.length > 1 &&
        s.frameCount > 1 &&
        (!s.contributedBlocks.length || s.contributedBlocks.includes("atoms")),
    );
    const coordinateCounts = new Map(
      state ? checkpoint?.coordinateCounts : undefined,
    );
    const inspect = (source: { id: string }, frame: Frame) => {
      if (!dynamic.some((s) => s.id === source.id)) return;
      const count = readAtomCoords(frame)?.n ?? 0;
      const expected = coordinateCounts.get(source.id);
      if (expected !== undefined && count !== expected) {
        throw new Error(
          `source ${source.id} changed from ${expected} to ${count} atoms with coordinates`,
        );
      }
      coordinateCounts.set(source.id, count);
    };
    let index = (state?.lastFrameIndex ?? -1) + 1;
    try {
      for (; index < target; index++) {
        if (!replay && !trajectory)
          throw new Error("trajectory required to read skipped frames");
        const frame = replay
          ? await replay.frame(index, dynamic.length ? inspect : undefined)
          : await trajectory.frame(index);
        state = stepUnwrap(frame, index, state, moleculeAware);
        if ((index + 1) % 32 === 0) await yieldToUi();
      }
      for (const source of dynamic)
        inspect(source, await source.trajectory.frame(target));
      if (tracks.some((t, i) => t.historyKey !== history[i])) {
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
        this._checkpoint = {
          state: current,
          history,
          wrapEnabled,
          upstreamKey: replay?.key,
          coordinateCounts,
        };
      }
      return output;
    } catch (error) {
      throw toIoError(error, `Unwrap trajectories at frame ${index}`);
    }
  }
}
