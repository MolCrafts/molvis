import type { Frame } from "@molcrafts/molvis-core/molrs";
import type { Modifier } from "./modifier";
import type { PipelineContext, SelectionMask } from "./types";

/**
 * The same object always has the same revision; a new object a new one.
 * Frames and masks are immutable once a step hands them on (copy-on-write),
 * so identity is their content's revision.
 */
const revisions = new WeakMap<object, number>();
let nextRevision = 1;

export function revisionOf(value: object): number {
  let revision = revisions.get(value);
  if (revision === undefined) {
    revision = nextRevision++;
    revisions.set(value, revision);
  }
  return revision;
}

/**
 * An `io.reads` entry: the step colours by the style manager's categorical
 * theme, so switching the theme reruns it.
 */
export const STYLE_CATEGORICAL = "style.categorical";

/** The context channels a step may write, by producer key. */
type Channel = "selectionSet" | "surfaces" | "polyhedra";
const CHANNELS: readonly Channel[] = ["selectionSet", "surfaces", "polyhedra"];

/** What one step wrote into the context, replayed when it is skipped. */
interface StepWrites {
  readonly entries: ReadonlyArray<readonly [Channel, string, unknown]>;
  readonly effects: ReadonlyArray<() => void>;
}

/** One step's last run. */
interface StepRun {
  readonly key: string;
  readonly frame: Frame;
  readonly selection: SelectionMask;
  readonly writes: StepWrites;
}

/** The context's channel contents before a step runs. */
export interface ContextSnapshot {
  readonly maps: ReadonlyMap<Channel, ReadonlyMap<string, unknown>>;
  readonly effects: number;
}

/**
 * Each step's last run, reused while what it reads is unchanged: its input
 * frame, the selection it is scoped to, its parameters, the frame index,
 * for a selection producer, the selections `$name` can read, and the
 * categorical theme for a step that declares it. One run
 * per step, so state a modifier keeps on itself from its last `apply`
 * always belongs to the run being reused.
 *
 * Dependencies follow the data, not the list: a step whose input frame and
 * scope did not change is reused even when a step before it reran, e.g. a
 * selection producer it is not scoped to.
 */
export class StepCache {
  private readonly runs = new Map<string, StepRun>();

  /**
   * The key of `modifier`'s run on `input`. `names` is what a selection
   * producer's `$name` can read: the object's named selections and the
   * masks earlier producers published; `null` for any other step.
   * `style` is the categorical colour strategy, for a step that declares
   * {@link STYLE_CATEGORICAL} among its reads; `null` otherwise.
   */
  key(
    modifier: Modifier,
    input: Frame,
    scope: SelectionMask | null,
    frameIndex: number | undefined,
    names: {
      revision: number;
      published: PipelineContext["selectionSet"];
    } | null,
    style: object | null,
  ): string {
    return JSON.stringify([
      frameIndex ?? null,
      style ? revisionOf(style) : 0,
      revisionOf(input),
      scope ? revisionOf(scope) : 0,
      names && [
        names.revision,
        [...names.published].map(([name, mask]) => [name, revisionOf(mask)]),
      ],
      modifier.params(),
    ]);
  }

  lookup(modifierId: string, key: string): StepRun | undefined {
    const run = this.runs.get(modifierId);
    return run?.key === key ? run : undefined;
  }

  snapshot(context: PipelineContext): ContextSnapshot {
    return {
      maps: new Map(
        CHANNELS.map((c) => [
          c,
          new Map<string, unknown>(context[c] as Map<string, unknown>),
        ]),
      ),
      effects: context.postRenderEffects.length,
    };
  }

  /** Remember a step's run: its output and what it wrote since `before`. */
  record(
    modifierId: string,
    key: string,
    frame: Frame,
    context: PipelineContext,
    before: ContextSnapshot,
  ): void {
    const entries: Array<readonly [Channel, string, unknown]> = [];
    for (const channel of CHANNELS) {
      const old = before.maps.get(channel);
      for (const [name, value] of context[channel] as Map<string, unknown>) {
        if (old?.get(name) !== value) entries.push([channel, name, value]);
      }
    }
    this.runs.set(modifierId, {
      key,
      frame,
      selection: context.currentSelection,
      writes: {
        entries,
        effects: context.postRenderEffects.slice(before.effects),
      },
    });
  }

  /** Write a reused run's output back into the context; returns its frame. */
  replay(run: StepRun, context: PipelineContext): Frame {
    for (const [channel, name, value] of run.writes.entries) {
      (context[channel] as Map<string, unknown>).set(name, value);
    }
    context.postRenderEffects.push(...run.writes.effects);
    context.currentSelection = run.selection;
    return run.frame;
  }

  forget(modifierId: string): void {
    this.runs.delete(modifierId);
  }

  clear(): void {
    this.runs.clear();
  }
}
