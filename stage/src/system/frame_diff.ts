import {
  type Block,
  cellChange,
  type Frame,
  frameChange,
} from "@molcrafts/molvis-core/molrs";
import { occupiedAtomCountForFrame } from "./occupancy";
import type { SectionUpdates } from "./trajectory";

export type FrameUpdateKind = "position" | "bond" | "full";

/**
 * Store-index view of a transition: the {@link SectionUpdates} of the
 * previous and next frames, when the trajectory's provider keeps one
 * (`Trajectory.sectionUpdates`). Either side missing disables the index
 * path and the classifier compares values.
 */
export interface SectionUpdateTransition {
  previous: SectionUpdates | undefined;
  next: SectionUpdates | undefined;
}

export interface FrameTransitionDecision {
  kind: FrameUpdateKind;
  reasons: string[];
  stats: {
    atomCount: number;
    bondCount: number;
  };
}

function decision(
  kind: FrameUpdateKind,
  atomCount: number,
  bondCount: number,
  ...reasons: string[]
): FrameTransitionDecision {
  return {
    kind,
    reasons,
    stats: { atomCount, bondCount },
  };
}

/** molrs `FrameChange.kind` in this module's vocabulary. */
const KIND: Record<string, FrameUpdateKind> = {
  positions: "position",
  bonds: "bond",
  full: "full",
};

function occupiedCount(frame: Frame, atoms: Block, n: number): number | null {
  if (!atoms.has("x") || !atoms.has("y") || !atoms.has("z")) return null;
  const x = atoms.view("x") as Float64Array;
  const y = atoms.view("y") as Float64Array;
  const z = atoms.view("z") as Float64Array;
  if (x.length < n) return null;
  return occupiedAtomCountForFrame(frame, x, y, z, n);
}

/**
 * Occupancy before and after, when it changed: molpack parks unplaced
 * molecules at the origin with the row count fixed, so growth keeps every
 * count the comparison sees.
 */
function occupancyChange(
  previous: Frame,
  next: Frame,
  n: number,
): string | null {
  const before = occupiedCount(previous, previous.get("atoms"), n);
  const after = occupiedCount(next, next.get("atoms"), n);
  if (before === null || after === null || before === after) return null;
  return `Occupancy changed: ${before} -> ${after}`;
}

/**
 * Index-driven verdict for a transition whose provider exposes molrec section
 * update ids.
 *
 * Every block section (atoms included) is a CSR update list in the store: a
 * frame resolves to the latest update at or before it, and bit-identical
 * content earns no new update. So an unchanged id proves identical rows
 * without touching a value, while a changed id on any topology section
 * (bonds, angles, …) or a section appearing / disappearing is a rebuild. The
 * atoms section bumps whenever positions move, so its id says nothing by
 * itself; the caller still runs the O(1) row-count and the occupancy guards
 * before consulting this.
 *
 * Assumption pinned here: within a run, an atoms update changes coordinates
 * and per-frame scalars, not identity columns (`element`). A store that
 * rewrites identity per frame must be replayed with Create bonds on.
 */
function classifyBySectionUpdates(
  previous: SectionUpdates,
  next: SectionUpdates,
): { kind: "position" | "full"; reason: string } {
  if (previous.size !== next.size) {
    return { kind: "full", reason: "Store index: block set changed" };
  }
  for (const [name, update] of next) {
    const before = previous.get(name);
    if (before === undefined) {
      return { kind: "full", reason: `Store index: ${name} block appeared` };
    }
    if (name !== "atoms" && before !== update) {
      return {
        kind: "full",
        reason: `Store index: ${name} block updated (${before} -> ${update})`,
      };
    }
  }
  return {
    kind: "position",
    reason: "Store index: topology blocks unchanged; only atoms updated",
  };
}

/**
 * What the step from `previous` to `next` invalidates. molrs
 * `frameChange` compares the box, the atom count, the species and the bonds;
 * this adds the store index (when both sides carry one, it decides the blocks
 * after the box and the counts) and the occupancy of molpack growth.
 */
export function classifyFrameTransition(
  previous: Frame | null,
  next: Frame,
  updates?: SectionUpdateTransition,
): FrameTransitionDecision {
  const nextAtoms = next.has("atoms") ? next.get("atoms") : undefined;
  const nextAtomCount = nextAtoms?.nRows ?? 0;
  const nextBondCount = next.has("bonds") ? next.get("bonds").nRows : 0;
  const full = (reason: string) =>
    decision("full", nextAtomCount, nextBondCount, reason);

  if (!previous) return full("No previous frame available");

  if (updates?.previous && updates.next) {
    // The index tracks blocks only: the box and the counts come first.
    const cell = cellChange(previous, next);
    if (cell) {
      const reason = cell.reason;
      cell.free();
      return full(reason);
    }
    const prevAtomCount = previous.has("atoms")
      ? previous.get("atoms").nRows
      : undefined;
    if (prevAtomCount === undefined || !nextAtoms) {
      return full("an atoms block is missing");
    }
    if (prevAtomCount !== nextAtomCount) {
      return full(`atom count changed: ${prevAtomCount} -> ${nextAtomCount}`);
    }
    const indexed = classifyBySectionUpdates(updates.previous, updates.next);
    if (indexed.kind === "full") return full(indexed.reason);
    const occupancy = occupancyChange(previous, next, nextAtomCount);
    if (occupancy) return full(occupancy);
    return decision("position", nextAtomCount, nextBondCount, indexed.reason);
  }

  const change = frameChange(previous, next);
  const { kind, stage, reason } = change;
  change.free();
  if (stage === "cell" || stage === "atoms") return full(reason);
  const occupancy = occupancyChange(previous, next, nextAtomCount);
  if (occupancy) return full(occupancy);
  return decision(KIND[kind], nextAtomCount, nextBondCount, reason);
}

/**
 * Playback `changeKind` after {@link classifyFrameTransition}.
 *
 * Create bonds rebuilds topology from the current coordinates. The
 * classifier only sees `system.frame` (pre-perceive), so a growth
 * trajectory with a stable atom count would otherwise stay on the
 * position fast path and keep the last frame's GPU bonds — reverse
 * play would not drop bonds or collapse the grown structure.
 */
export function resolvePlaybackChangeKind(
  decision: FrameTransitionDecision,
  perceiveBonds: boolean,
): "position" | "full" {
  // Opt-in Create bonds: the user asked for a fresh perceive every frame,
  // so the GPU topology must rebuild with it. Default (off) stays cheap.
  if (perceiveBonds) return "full";
  return decision.kind === "position" ? "position" : "full";
}
