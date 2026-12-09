/**
 * Pipeline edits as undo steps.
 *
 * An edit to the list (add, remove, reorder, enable, scope, owner, a data
 * source in or out) records the {@link PipelineLayout} before and after it;
 * undo and redo put one back. A param edit records the values it replaced,
 * and a run of edits to the same fields of one step merges into one undo.
 *
 * A data source that leaves the list is not freed while a step can still
 * bring it back: each step holds the sources of its two layouts, and a source
 * is disposed when the last step holding it leaves the history and it is not
 * in the list.
 */

import type { Reversible } from "@molcrafts/molvis-core/command";
import { DataSource } from "./data_source";
import { type PipelineLayout, sameLayout } from "./layout";
import type { Modifier } from "./modifier";
import type { ParamValues } from "./param_schema";
import type { ModifierPipeline } from "./pipeline";

/**
 * A change to the pipeline list. Return `false` when the change cannot be
 * undone (it reset the scene, say): the step then stays out of the history.
 */
export type PipelineEdit = (pipeline: ModifierPipeline) => unknown;

/** Who runs pipeline edits: the list, and how to put a layout back. */
export interface PipelineEditOwner {
  readonly pipeline: ModifierPipeline;
  /** Restore `layout` and re-run the pipeline. */
  restoreLayout(layout: PipelineLayout): Promise<void>;
}

const holds = new WeakMap<DataSource, number>();

function sourcesOf(layouts: readonly PipelineLayout[]): Set<DataSource> {
  const sources = new Set<DataSource>();
  for (const layout of layouts) {
    for (const entry of layout.entries) {
      if (entry instanceof DataSource) sources.add(entry);
    }
  }
  return sources;
}

function retain(sources: Iterable<DataSource>): void {
  for (const source of sources) holds.set(source, (holds.get(source) ?? 0) + 1);
}

function release(
  sources: Iterable<DataSource>,
  pipeline: ModifierPipeline,
): void {
  const live = new Set(pipeline.sources());
  for (const source of sources) {
    const left = (holds.get(source) ?? 1) - 1;
    holds.set(source, left);
    if (left <= 0 && !live.has(source)) source.dispose();
  }
}

/** A source removed outside any undo step is freed at once. */
export function disposeUnheld(
  sources: Iterable<DataSource>,
  pipeline: ModifierPipeline,
): void {
  const live = new Set(pipeline.sources());
  for (const source of sources) {
    if ((holds.get(source) ?? 0) <= 0 && !live.has(source)) source.dispose();
  }
}

/** One edit to the pipeline list, undone by restoring the list before it. */
export class PipelineEditCommand implements Reversible<void> {
  private before: PipelineLayout | null = null;
  private after: PipelineLayout | null = null;
  private undoable = true;

  constructor(
    private readonly owner: PipelineEditOwner,
    private readonly edit: PipelineEdit,
  ) {}

  async do(): Promise<void> {
    if (this.after) {
      await this.owner.restoreLayout(this.after);
      return;
    }
    const pipeline = this.owner.pipeline;
    const before = pipeline.layout();
    try {
      this.undoable = (await this.edit(pipeline)) !== false;
    } catch (error) {
      // A refused edit leaves the list as it found it.
      const stray = pipeline
        .sources()
        .filter((s) => !before.entries.includes(s));
      await this.owner.restoreLayout(before);
      disposeUnheld(stray, pipeline);
      throw error;
    }
    this.before = before;
    this.after = pipeline.layout();
    if (this.undoable) retain(sourcesOf([this.before, this.after]));
  }

  async undo(): Promise<void> {
    if (this.before) await this.owner.restoreLayout(this.before);
  }

  isEmpty(): boolean {
    return (
      !this.undoable ||
      !this.before ||
      !this.after ||
      sameLayout(this.before, this.after)
    );
  }

  discard(): void {
    if (!this.undoable || !this.before || !this.after) return;
    release(sourcesOf([this.before, this.after]), this.owner.pipeline);
  }
}

/** Edits of one step's same fields this close together merge into one undo. */
const MERGE_WINDOW_MS = 1500;

/** A patch to one step's params; undo puts the replaced values back. */
export class SetModifierParamsCommand implements Reversible<ParamValues> {
  private replaced: ParamValues | null = null;
  private at = Date.now();

  constructor(
    private readonly modifier: Modifier,
    private patch: Readonly<Record<string, unknown>>,
    /** Re-run the pipeline after a change. */
    private readonly rerun: () => Promise<unknown>,
  ) {}

  async do(): Promise<ParamValues> {
    const current = this.modifier.params();
    const replaced = Object.fromEntries(
      Object.keys(this.patch).map((key) => [key, current[key]]),
    );
    this.modifier.setParams(this.patch);
    this.replaced ??= replaced;
    await this.rerun();
    return this.modifier.params();
  }

  async undo(): Promise<void> {
    if (!this.replaced) return;
    this.modifier.setParams(this.replaced);
    await this.rerun();
  }

  mergeWith(next: Reversible): boolean {
    if (
      !(next instanceof SetModifierParamsCommand) ||
      next.modifier !== this.modifier ||
      next.at - this.at > MERGE_WINDOW_MS
    ) {
      return false;
    }
    const keys = Object.keys(this.patch);
    const nextKeys = Object.keys(next.patch);
    if (
      keys.length !== nextKeys.length ||
      !keys.every((key) => key in next.patch)
    ) {
      return false;
    }
    this.patch = next.patch;
    this.at = next.at;
    return true;
  }
}
