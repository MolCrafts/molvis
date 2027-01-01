import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { MolecularObject } from "../scene/molecular_object";
import { logger } from "../utils/logger";
import type { DrawBoxModifier } from "./draw_box";
import { executionOrder, isFrameBoxProvider } from "./execution_order";
import { type Modifier, ModifierCapability } from "./modifier";
import { isSelectionProducer } from "./nato_ids";
import { STYLE_CATEGORICAL, type StepCache } from "./step_cache";
import {
  createDefaultContext,
  type FrameChangeKind,
  type PipelineContext,
  SelectionMask,
} from "./types";

/** A pipeline run was superseded by a newer one or cancelled. */
export class PipelineCancelledError extends Error {
  constructor() {
    super("Pipeline run cancelled");
    this.name = "PipelineCancelledError";
  }
}

/** How one pass runs its steps. */
export interface StepRun {
  readonly frameIndex: number;
  readonly changeKind: FrameChangeKind;
  readonly signal: AbortSignal;
  /** False for an evaluation: draw steps are skipped. */
  readonly present: boolean;
  readonly cache: StepCache;
  /** A step's validation: its errors, or `null` when it is valid. */
  readonly onValidated: (modifier: Modifier, errors: string[] | null) => void;
  /** Stop before this step (an upstream evaluation), or run them all. */
  readonly before: Modifier | null;
  /** The output of the steps before `before` at another frame. */
  readonly upstream: (frameIndex: number, before: Modifier) => Promise<Frame>;
}

/**
 * Apply every enabled step to `head`. With `present` false a draw step is
 * skipped, except that a box provider still writes its cell.
 */
export async function runSteps(
  modifiers: readonly Modifier[],
  head: Frame,
  object: MolecularObject,
  run: StepRun,
): Promise<{ frame: Frame; context: PipelineContext }> {
  const { frameIndex, signal, cache } = run;
  let frame = head;
  const context = createDefaultContext(
    frame,
    object,
    frameIndex,
    run.changeKind,
    signal,
  );
  context.isReference = !run.present;
  const atomsBlock = frame.has("atoms") ? frame.get("atoms") : undefined;
  const atomCount = atomsBlock?.nRows ?? 0;

  for (const modifier of executionOrder(modifiers)) {
    if (modifier === run.before) break;
    if (!modifier.enabled) continue;
    if (signal.aborted) throw new PipelineCancelledError();
    if (!run.present && modifier.capabilities.has(ModifierCapability.Draws)) {
      if (isFrameBoxProvider(modifier)) {
        frame = (modifier as DrawBoxModifier).withFrameBox(frame);
      }
      continue;
    }

    let scope: SelectionMask | null = null;
    if (modifier.selectionScopeId !== null) {
      const scopedMask = context.outputs.selections.get(
        modifier.selectionScopeId,
      );
      if (scopedMask === undefined) {
        // The scope produced no mask this pass (disabled, or refused by
        // its own validate). Running on whatever selection the previous
        // modifier left would act on the wrong atoms — usually all of them.
        cache.forget(modifier.id);
        if (run.present) modifier.cleanup?.(object);
        logger.warn(
          `Modifier ${modifier.name} skipped: its selection scope ${modifier.selectionScopeId} produced no selection`,
        );
        continue;
      }
      scope = scopedMask;
      context.currentSelection = scopedMask;
    } else {
      context.currentSelection = SelectionMask.all(atomCount);
    }

    // A draw paints every pass; any other step is reused while what it
    // reads is unchanged (see StepCache).
    const key = modifier.capabilities.has(ModifierCapability.Draws)
      ? null
      : cache.key(
          modifier,
          frame,
          scope,
          frameIndex,
          // A filter carries every published mask onto the rows it keeps.
          isSelectionProducer(modifier) ||
            modifier.schema.io.writes.includes("atoms")
            ? {
                revision: object.selections.revision,
                published: context.outputs.selections,
              }
            : null,
          modifier.schema.io.reads.includes(STYLE_CATEGORICAL)
            ? object.services.styleManager.getCategoricalStrategy()
            : null,
        );
    context.upstreamAt = (index) => run.upstream(index, modifier);
    const reused = key === null ? undefined : cache.lookup(modifier.id, key);
    if (reused) {
      frame = cache.replay(reused, context);
    } else {
      const validation = modifier.validate(frame, context);
      if (!validation.valid) {
        cache.forget(modifier.id);
        run.onValidated(modifier, validation.errors ?? []);
        continue;
      }
      run.onValidated(modifier, null);

      const before = key === null ? null : cache.snapshot(context);
      let output: Frame;
      try {
        // `await` covers both sync (Frame) and async (Promise<Frame>)
        // returns — see Modifier.apply doc. Draw modifiers rely on this
        // to flush shader-compile awaits before applySceneIndexToMeshes.
        output = await modifier.apply(frame, context);
      } catch (error) {
        if (signal.aborted) throw new PipelineCancelledError();
        throw error;
      }
      // A step that finished after its run was superseded hands back a
      // result nobody will present; keep it out of the cache too.
      if (signal.aborted) throw new PipelineCancelledError();
      frame = output;
      if (key !== null && before !== null) {
        cache.record(modifier.id, key, frame, context, before);
      }
    }

    if (isSelectionProducer(modifier)) {
      context.outputs.selections.set(modifier.id, context.currentSelection);
      context.outputs.attributes.set(
        `${modifier.id}.count`,
        context.currentSelection.count(),
      );
    }
  }
  return { frame, context };
}
