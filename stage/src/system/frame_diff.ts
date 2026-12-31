import { AtomSpecies } from "@molcrafts/molvis-core";
import type { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import { isExactOrigin, occupiedAtomCountForFrame } from "./occupancy";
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

function equalNumberArray(
  left: Float32Array | Float64Array | Uint32Array | BigUint64Array,
  right: Float32Array | Float64Array | Uint32Array | BigUint64Array,
): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

function equalStringArray(left: string[], right: string[]): boolean {
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    if (left[i] !== right[i]) return false;
  }
  return true;
}

// `copy("element")` materializes the whole element column out of WASM —
// the dominant cost of classifying a transition on large systems. During
// playback the same Frame object is compared as `next` on one seek and
// `previous` on the next, and trajectory frames are immutable, so cache the
// copied column keyed weakly on the Frame. Entries are collected when the
// frame is GC'd / freed. `null` means "no element column".
const elementColumnCache = new WeakMap<Frame, string[] | null>();

function getElementColumn(frame: Frame, atoms: Block): string[] | null {
  const cached = elementColumnCache.get(frame);
  if (cached !== undefined) return cached;
  const column = new AtomSpecies(atoms).has()
    ? new AtomSpecies(atoms).symbols()
    : null;
  elementColumnCache.set(frame, column);
  return column;
}

function compareOptionalElement(
  leftFrame: Frame,
  leftAtoms: Block,
  rightFrame: Frame,
  rightAtoms: Block,
): boolean {
  // Canonical atomic numbers decide species; raw symbols are a file-boundary
  // fallback. Type-only frames have no species column.
  const left = getElementColumn(leftFrame, leftAtoms);
  const right = getElementColumn(rightFrame, rightAtoms);
  if (left === null && right === null) return true;
  if (left === null || right === null) return false;
  return equalStringArray(left, right);
}

function occupancyChange(
  previous: Frame,
  prevAtoms: Block,
  next: Frame,
  nextAtoms: Block,
): string | undefined {
  const n = nextAtoms.nRows;
  const a = viewAtomCoords(prevAtoms);
  const b = viewAtomCoords(nextAtoms);
  if (!a || !b || a.x.length < n || b.x.length < n) return;
  const before = occupiedAtomCountForFrame(previous, a.x, a.y, a.z, n);
  const after = occupiedAtomCountForFrame(next, b.x, b.y, b.z, n);
  if (before !== after) return `Occupancy changed: ${before} -> ${after}`;
  if (before === n) return;

  // A sparse slot can change owners even when the occupied count is stable.
  for (let i = 0; i < n; i++) {
    if (
      isExactOrigin(a.x[i], a.y[i], a.z[i]) !==
      isExactOrigin(b.x[i], b.y[i], b.z[i])
    )
      return `Occupancy changed at atom row ${i}`;
  }
}

function hasSameBondTopology(leftBonds: Block, rightBonds: Block): boolean {
  const leftI = leftBonds.view("atomi") as BigUint64Array;
  const leftJ = leftBonds.view("atomj") as BigUint64Array;
  const rightI = rightBonds.view("atomi") as BigUint64Array;
  const rightJ = rightBonds.view("atomj") as BigUint64Array;

  if (!leftI || !leftJ || !rightI || !rightJ) {
    return false;
  }
  if (!equalNumberArray(leftI, rightI)) return false;
  if (!equalNumberArray(leftJ, rightJ)) return false;

  const leftType = leftBonds.view("bond_type") as BigUint64Array;
  const rightType = rightBonds.view("bond_type") as BigUint64Array;
  const leftNumber = leftBonds.view("bond_number") as BigUint64Array;
  const rightNumber = rightBonds.view("bond_number") as BigUint64Array;
  if (!leftType && !rightType && !leftNumber && !rightNumber) return true;
  if ((!leftType && rightType) || (leftType && !rightType)) return false;
  if ((!leftNumber && rightNumber) || (leftNumber && !rightNumber))
    return false;

  const count = leftBonds.nRows;
  for (let i = 0; i < count; i++) {
    if ((leftType?.[i] ?? 0n) !== (rightType?.[i] ?? 0n)) return false;
    if ((leftNumber?.[i] ?? 0n) !== (rightNumber?.[i] ?? 0n)) return false;
  }
  return true;
}

/**
 * Index-driven verdict for a transition whose provider exposes molrec section
 * update ids. `null` when either side has no index.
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
): { kind: "position" | "full"; reason: string } | null {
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

export function classifyFrameTransition(
  previous: Frame | null,
  next: Frame,
  updates?: SectionUpdateTransition,
): FrameTransitionDecision {
  const nextAtoms = next.has("atoms") ? next.get("atoms") : undefined;
  const nextAtomCount = nextAtoms?.nRows ?? 0;
  const nextBondCount = next.has("bonds") ? next.get("bonds").nRows : 0;

  if (!previous) {
    return decision(
      "full",
      nextAtomCount,
      nextBondCount,
      "No previous frame available",
    );
  }

  // A changed cell needs new box geometry and periodic bond placements.
  // Check before the store-index shortcut, which tracks blocks only.
  const previousBox = previous.box;
  const nextBox = next.box;
  if (!!previousBox !== !!nextBox) {
    return decision(
      "full",
      nextAtomCount,
      nextBondCount,
      "Box presence changed",
    );
  }
  if (previousBox && nextBox) {
    const previousPbc = previousBox.pbc();
    const nextPbc = nextBox.pbc();
    if (previousPbc.some((value, axis) => value !== nextPbc[axis])) {
      return decision(
        "full",
        nextAtomCount,
        nextBondCount,
        "Box periodicity changed",
      );
    }
    for (const field of ["h", "origin"] as const) {
      const before = previousBox[field]();
      const after = nextBox[field]();
      try {
        if (
          !equalNumberArray(
            before.toCopy() as Float64Array,
            after.toCopy() as Float64Array,
          )
        ) {
          return decision(
            "full",
            nextAtomCount,
            nextBondCount,
            `Box ${field} changed`,
          );
        }
      } finally {
        before.free();
        after.free();
      }
    }
  }

  const prevAtoms = previous.has("atoms") ? previous.get("atoms") : undefined;
  if (!prevAtoms || !nextAtoms) {
    return decision(
      "full",
      nextAtomCount,
      nextBondCount,
      "Atoms block is missing in previous or next frame",
    );
  }

  const prevAtomCount = prevAtoms.nRows;
  if (prevAtomCount !== nextAtomCount) {
    return decision(
      "full",
      nextAtomCount,
      nextBondCount,
      `Atom count changed: ${prevAtomCount} -> ${nextAtomCount}`,
    );
  }

  // Index path first: skip the O(N) occupancy walk when the store already
  // knows topology changed. Occupancy still runs when the index says
  // "position" (molpack growth keeps nrows fixed).
  const indexed =
    updates?.previous && updates.next
      ? classifyBySectionUpdates(updates.previous, updates.next)
      : null;
  if (indexed?.kind === "full")
    return decision("full", nextAtomCount, nextBondCount, indexed.reason);

  const changed = occupancyChange(previous, prevAtoms, next, nextAtoms);
  if (changed) return decision("full", nextAtomCount, nextBondCount, changed);
  if (indexed)
    return decision("position", nextAtomCount, nextBondCount, indexed.reason);

  if (!compareOptionalElement(previous, prevAtoms, next, nextAtoms)) {
    return decision(
      "full",
      nextAtomCount,
      nextBondCount,
      "Atom element column changed",
    );
  }

  const prevBonds = previous.has("bonds") ? previous.get("bonds") : undefined;
  const nextBonds = next.has("bonds") ? next.get("bonds") : undefined;
  const prevHasBonds = !!prevBonds && prevBonds.nRows > 0;
  const nextHasBonds = !!nextBonds && nextBonds.nRows > 0;

  if (prevHasBonds !== nextHasBonds) {
    return decision(
      "full",
      nextAtomCount,
      nextBondCount,
      "Bond block presence changed",
    );
  }

  if (!prevHasBonds && !nextHasBonds) {
    return decision(
      "position",
      nextAtomCount,
      0,
      "No bonds in both frames; only positions can change",
    );
  }

  const prevBondCount = prevBonds?.nRows ?? 0;
  if (prevBondCount !== nextBondCount) {
    return decision(
      "full",
      nextAtomCount,
      nextBondCount,
      `Bond count changed: ${prevBondCount} -> ${nextBondCount}`,
    );
  }

  if (!prevBonds || !nextBonds) {
    return decision(
      "full",
      nextAtomCount,
      nextBondCount,
      "Bond block missing unexpectedly",
    );
  }

  if (!hasSameBondTopology(prevBonds, nextBonds)) {
    return decision(
      "bond",
      nextAtomCount,
      nextBondCount,
      "Bond topology/order changed while counts remained stable",
    );
  }

  return decision(
    "position",
    nextAtomCount,
    nextBondCount,
    "Topology unchanged; position-only update",
  );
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
