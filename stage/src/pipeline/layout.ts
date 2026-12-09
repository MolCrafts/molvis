/**
 * The pipeline list and each entry's wiring, as a value: what an undo step
 * keeps to put the list back. Entries are held by reference, so a removed
 * step comes back as itself — its params, caches and id intact.
 */

import { DataSource } from "./data_source";
import type { PipelineEntry } from "./entry";
import type { Modifier } from "./modifier";
import { Session } from "./session";

/** One entry's switch and links. Sources and the session have no links. */
export interface EntryWiring {
  readonly enabled: boolean;
  readonly selectionScopeId: string | null;
  readonly sourceOwnerId: string | null;
}

export interface PipelineLayout {
  readonly entries: readonly PipelineEntry[];
  readonly wiring: ReadonlyMap<PipelineEntry, EntryWiring>;
}

function asModifier(entry: PipelineEntry): Modifier | null {
  return entry instanceof DataSource || entry instanceof Session
    ? null
    : (entry as Modifier);
}

export function captureLayout(
  entries: readonly PipelineEntry[],
): PipelineLayout {
  const wiring = new Map<PipelineEntry, EntryWiring>();
  for (const entry of entries) {
    const modifier = asModifier(entry);
    wiring.set(entry, {
      enabled: entry.enabled,
      selectionScopeId: modifier?.selectionScopeId ?? null,
      sourceOwnerId: modifier?.sourceOwnerId ?? null,
    });
  }
  return { entries: [...entries], wiring };
}

/** Set every entry of `layout` back to its recorded wiring. */
export function applyWiring(layout: PipelineLayout): void {
  for (const [entry, wiring] of layout.wiring) {
    entry.enabled = wiring.enabled;
    const modifier = asModifier(entry);
    if (modifier) {
      modifier.selectionScopeId = wiring.selectionScopeId;
      modifier.sourceOwnerId = wiring.sourceOwnerId;
    }
  }
}

export function sameLayout(a: PipelineLayout, b: PipelineLayout): boolean {
  if (a.entries.length !== b.entries.length) return false;
  return a.entries.every((entry, i) => {
    const x = a.wiring.get(entry);
    const y = b.wiring.get(b.entries[i]);
    return (
      entry === b.entries[i] &&
      x?.enabled === y?.enabled &&
      x?.selectionScopeId === y?.selectionScopeId &&
      x?.sourceOwnerId === y?.sourceOwnerId
    );
  });
}
