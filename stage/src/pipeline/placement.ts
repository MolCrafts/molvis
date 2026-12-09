/**
 * Where a step goes in the pipeline list, and whether a list keeps the
 * order around the periodic cell. {@link ModifierPipeline.addModifier} and
 * {@link ModifierPipeline.reorderEntry} hold every list to these rules.
 */

import { DataSource } from "./data_source";
import type { PipelineEntry } from "./entry";
import { type Modifier, ModifierCapability } from "./modifier";
import { Session } from "./session";

/** Whether `entry` is a modifier (not a source or the session) with `capability`. */
function hasCapability(
  entry: PipelineEntry,
  capability: ModifierCapability,
): boolean {
  return (
    !(entry instanceof DataSource) &&
    !(entry instanceof Session) &&
    (entry as Modifier).capabilities.has(capability)
  );
}

/** Index of the first modifier with `capability`, or `null` if there is none. */
export function firstIndexWith(
  entries: readonly PipelineEntry[],
  capability: ModifierCapability,
): number | null {
  const i = entries.findIndex((e) => hasCapability(e, capability));
  return i === -1 ? null : i;
}

/** Index of the last modifier with `capability`, or `null` if there is none. */
function lastIndexWith(
  entries: readonly PipelineEntry[],
  capability: ModifierCapability,
): number | null {
  for (let i = entries.length - 1; i >= 0; i--) {
    if (hasCapability(entries[i], capability)) return i;
  }
  return null;
}

/**
 * The order around an `EndsPeriodicCell` step (Boundary) holds: every
 * `NeedsPeriodicCell` step sits before the first one, and every
 * `PerceivesBonds` step after the last one.
 */
export function keepsCellOrder(entries: readonly PipelineEntry[]): boolean {
  const cap = ModifierCapability;
  const ends = firstIndexWith(entries, cap.EndsPeriodicCell);
  if (ends === null) return true;
  const lastEnds = lastIndexWith(entries, cap.EndsPeriodicCell) ?? ends;
  const lastReader = lastIndexWith(entries, cap.NeedsPeriodicCell);
  const firstBonds = firstIndexWith(entries, cap.PerceivesBonds);
  return (
    (lastReader === null || lastReader < ends) &&
    (firstBonds === null || firstBonds > lastEnds)
  );
}

/** Where `modifier` goes in `entries` (see `ModifierPipeline.addModifier`). */
export function insertIndexFor(
  entries: readonly PipelineEntry[],
  modifier: Modifier,
): number {
  const cap = ModifierCapability;
  const has = (c: ModifierCapability) => modifier.capabilities.has(c);

  let insertIndex = entries.length;
  if (
    (has(cap.TransformsData) || has(cap.ProducesGeometry)) &&
    !has(cap.Draws)
  ) {
    const firstDraw = firstIndexWith(entries, cap.Draws);
    if (firstDraw !== null) insertIndex = firstDraw;
  }
  // A step that reads the periodic cell goes before the step that ends
  // it (Replicate before Boundary), or it would tile the finite cluster.
  if (has(cap.NeedsPeriodicCell)) {
    const ends = firstIndexWith(entries, cap.EndsPeriodicCell);
    if (ends !== null && ends < insertIndex) insertIndex = ends;
  }
  // Boundary goes before the step that perceives bonds, and that step
  // after Boundary: Boundary cannot carry a bonds block.
  if (has(cap.EndsPeriodicCell)) {
    const bonds = firstIndexWith(entries, cap.PerceivesBonds);
    if (bonds !== null && bonds < insertIndex) insertIndex = bonds;
    const reader = lastIndexWith(entries, cap.NeedsPeriodicCell);
    if (reader !== null && reader >= insertIndex) insertIndex = reader + 1;
  }
  if (has(cap.PerceivesBonds)) {
    const ends = lastIndexWith(entries, cap.EndsPeriodicCell);
    if (ends !== null && ends >= insertIndex) insertIndex = ends + 1;
  }
  return insertIndex;
}
