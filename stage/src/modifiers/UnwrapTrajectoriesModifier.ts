import type { Frame } from "@molcrafts/molvis-core/molrs";
import { frameWithCoords, stepUnwrap, type UnwrapState } from "../coords";
import { toIoError } from "../io/load_error";
import { BaseModifier, ModifierCapability } from "../pipeline/modifier";
import type { PipelineContext } from "../pipeline/types";
import { yieldToUi } from "../utils/yield_ui";

/** Replay adjacent minimum-image steps, retaining just one checkpoint. */
export class UnwrapTrajectoriesModifier extends BaseModifier {
  static readonly NAME = "Unwrap trajectories";

  private _moleculeAware = true;
  private _checkpoint: {
    state: UnwrapState;
    history: symbol[];
    wrapEnabled: boolean;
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

  getCacheKey(): string {
    return `${super.getCacheKey()}:${this._moleculeAware}`;
  }

  async apply(input: Frame, context: PipelineContext): Promise<Frame> {
    const trajectory = context.app?.system?.trajectory;
    const target = context.frameIndex ?? trajectory?.currentIndex ?? 0;
    const pipeline = context.app?.modifierPipeline;
    const sources = pipeline?.sources().filter((s) => s.enabled) ?? [];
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
      checkpoint.history.length === history.length &&
      history.every((key, i) => key === checkpoint.history[i])
        ? checkpoint.state
        : null;

    let index = (state?.lastFrameIndex ?? -1) + 1;
    try {
      for (; index < target; index++) {
        if (!sources.length && !trajectory)
          throw new Error("trajectory required to read skipped frames");
        const frame = sources.length
          ? await pipeline.composeHead(index)
          : await trajectory.frame(index);
        state = stepUnwrap(frame, index, state, moleculeAware);
        if ((index + 1) % 32 === 0) await yieldToUi();
      }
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
      // The displayed input can include upstream edits. Only the composed
      // prefix can be reused when the next call reads history via composeHead.
      if (!sources.length) state = current;
      if (moleculeAware === this._moleculeAware) {
        this._checkpoint = state ? { state, history, wrapEnabled } : null;
      }
      return output;
    } catch (error) {
      throw toIoError(error, `Unwrap trajectories at frame ${index}`);
    }
  }
}
