import { Box, Cell, Frame, type Pbc } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import {
  classifyFrameTransition,
  resolvePlaybackChangeKind,
} from "../../src/system/frame_diff";

interface AtomSpec {
  x: number;
  y: number;
  z: number;
  element: string;
  atomicNumber?: number;
  type?: string;
}

interface BondSpec {
  i: number;
  j: number;
  /** Display/Lewis order; 1.5 maps to aromatic bond_type=4. */
  order: number;
}

function buildAtomBlock(frame: Frame, atoms: AtomSpec[]): void {
  const block = frame.createBlock("atoms");
  block.set("x", new Float64Array(atoms.map((atom) => atom.x)));
  block.set("y", new Float64Array(atoms.map((atom) => atom.y)));
  block.set("z", new Float64Array(atoms.map((atom) => atom.z)));
  block.set(
    "element",
    atoms.map((atom) => atom.element),
  );
  if (atoms.some((atom) => atom.atomicNumber !== undefined)) {
    block.set(
      "atomic_number",
      BigUint64Array.from(atoms, (atom) => BigInt(atom.atomicNumber ?? 0)),
    );
  }
  if (atoms.some((atom) => atom.type !== undefined)) {
    block.set(
      "type",
      atoms.map((atom) => atom.type ?? ""),
    );
  }
}

interface LammpsAtomSpec {
  x: number;
  y: number;
  z: number;
  /** LAMMPS dump numeric type (molrs `type_id`) — no `element` at all. */
  type: number;
}

function buildBondBlock(frame: Frame, bonds: BondSpec[]): void {
  // molrs: bond_type + bond_number (uint). BondSpec.order 1.5 → aromatic type 4.
  const kekule = (order: number) => Math.max(1, Math.min(3, Math.round(order)));
  const block = frame.createBlock("bonds");
  block.set(
    "atomi",
    BigUint64Array.from(bonds, (bond) => BigInt(bond.i)),
  );
  block.set(
    "atomj",
    BigUint64Array.from(bonds, (bond) => BigInt(bond.j)),
  );
  block.set(
    "bond_type",
    BigUint64Array.from(bonds, (bond) =>
      BigInt(bond.order === 1.5 ? 4 : kekule(bond.order)),
    ),
  );
  block.set(
    "bond_number",
    BigUint64Array.from(bonds, (bond) =>
      BigInt(bond.order === 1.5 ? 0 : kekule(bond.order)),
    ),
  );
}

function buildFrame(atoms: AtomSpec[], bonds?: BondSpec[]): Frame {
  const frame = new Frame();
  buildAtomBlock(frame, atoms);
  if (bonds && bonds.length > 0) buildBondBlock(frame, bonds);
  return frame;
}

function buildLammpsFrame(atoms: LammpsAtomSpec[]): Frame {
  const frame = new Frame();
  const block = frame.createBlock("atoms");
  block.set("x", new Float64Array(atoms.map((atom) => atom.x)));
  block.set("y", new Float64Array(atoms.map((atom) => atom.y)));
  block.set("z", new Float64Array(atoms.map((atom) => atom.z)));
  block.set(
    "type_id",
    BigUint64Array.from(atoms, (atom) => BigInt(atom.type)),
  );
  return frame;
}

function cube(
  edge: number,
  origin: [number, number, number] = [0, 0, 0],
  pbc: Pbc = [true, true, true],
): Box {
  return new Box(
    Cell.lengths(new Float64Array([edge, edge, edge])),
    new Float64Array(origin),
    pbc,
  );
}

describe("classifyFrameTransition", () => {
  it.each([
    "h",
    "origin",
    "pbc",
    "presence",
  ] as const)("rebuilds when box %s changes even with unchanged store sections", (field) => {
    const previous = buildFrame([{ x: 0, y: 0, z: 0, element: "C" }]);
    const next = buildFrame([{ x: 1, y: 0, z: 0, element: "C" }]);
    previous.box = cube(10);
    next.box = cube(10);
    const sections = new Map([["atoms", 0]]);
    const updates = { previous: sections, next: sections };
    expect(classifyFrameTransition(previous, next, updates).kind).toBe(
      "position",
    );
    next.box = {
      presence: undefined,
      pbc: cube(10, [0, 0, 0], [true, false, true]),
      h: cube(12),
      origin: cube(10, [1, 0, 0]),
    }[field];
    expect(classifyFrameTransition(previous, next, updates).kind).toBe("full");
  });

  it("rebuilds when canonical species changes beside stale raw symbols", () => {
    const previous = buildFrame([
      { x: 0, y: 0, z: 0, element: "C", atomicNumber: 6 },
    ]);
    const next = buildFrame([
      { x: 1, y: 0, z: 0, element: "C", atomicNumber: 8 },
    ]);
    expect(classifyFrameTransition(previous, next).kind).toBe("full");
  });

  it("returns full when previous frame is missing", () => {
    const next = buildFrame([{ x: 0, y: 0, z: 0, element: "C" }]);
    const decision = classifyFrameTransition(null, next);
    expect(decision.kind).toBe("full");
  });

  it("returns full when atom count changes", () => {
    const previous = buildFrame([{ x: 0, y: 0, z: 0, element: "C" }]);
    const next = buildFrame([
      { x: 0, y: 0, z: 0, element: "C" },
      { x: 1, y: 0, z: 0, element: "H" },
    ]);
    const decision = classifyFrameTransition(previous, next);
    expect(decision.kind).toBe("full");
  });

  it("returns full when atom identity column changes", () => {
    const previous = buildFrame([
      { x: 0, y: 0, z: 0, element: "C" },
      { x: 1, y: 0, z: 0, element: "H" },
    ]);
    const next = buildFrame([
      { x: 0.2, y: 0, z: 0, element: "N" },
      { x: 1.2, y: 0, z: 0, element: "H" },
    ]);
    const decision = classifyFrameTransition(previous, next);
    expect(decision.kind).toBe("full");
  });

  it("returns bond when topology changes with stable counts", () => {
    const previous = buildFrame(
      [
        { x: 0, y: 0, z: 0, element: "C" },
        { x: 1, y: 0, z: 0, element: "H" },
        { x: 0, y: 1, z: 0, element: "H" },
      ],
      [
        { i: 0, j: 1, order: 1 },
        { i: 0, j: 2, order: 1 },
      ],
    );
    const next = buildFrame(
      [
        { x: 0.1, y: 0, z: 0, element: "C" },
        { x: 1.1, y: 0, z: 0, element: "H" },
        { x: 0.1, y: 1, z: 0, element: "H" },
      ],
      [
        { i: 0, j: 1, order: 1 },
        { i: 1, j: 2, order: 1 },
      ],
    );
    const decision = classifyFrameTransition(previous, next);
    expect(decision.kind).toBe("bond");
  });

  it("returns full when bond count changes", () => {
    const previous = buildFrame(
      [
        { x: 0, y: 0, z: 0, element: "C" },
        { x: 1, y: 0, z: 0, element: "H" },
        { x: 0, y: 1, z: 0, element: "H" },
      ],
      [{ i: 0, j: 1, order: 1 }],
    );
    const next = buildFrame(
      [
        { x: 0, y: 0, z: 0, element: "C" },
        { x: 1, y: 0, z: 0, element: "H" },
        { x: 0, y: 1, z: 0, element: "H" },
      ],
      [
        { i: 0, j: 1, order: 1 },
        { i: 0, j: 2, order: 1 },
      ],
    );
    const decision = classifyFrameTransition(previous, next);
    expect(decision.kind).toBe("full");
  });

  it("returns position on LAMMPS-style frames with no element column", () => {
    // Per convention, `element` is optional. Frames that only have `type`
    // still classify as `position` when atom count and coords structure match.
    const previous = buildLammpsFrame([
      { x: 0, y: 0, z: 0, type: 1 },
      { x: 1, y: 0, z: 0, type: 2 },
    ]);
    const next = buildLammpsFrame([
      { x: 0.1, y: 0, z: 0, type: 1 },
      { x: 1.1, y: 0, z: 0, type: 2 },
    ]);
    const decision = classifyFrameTransition(previous, next);
    expect(decision.kind).toBe("position");
  });

  it("is stable across repeated classification of the same pair (element cache)", () => {
    const previous = buildFrame([
      { x: 0, y: 0, z: 0, element: "C" },
      { x: 1, y: 0, z: 0, element: "H" },
    ]);
    const next = buildFrame([
      { x: 0.2, y: 0, z: 0, element: "C" },
      { x: 1.2, y: 0, z: 0, element: "H" },
    ]);
    // The element column is cached per-Frame; classifying twice must agree.
    expect(classifyFrameTransition(previous, next).kind).toBe("position");
    expect(classifyFrameTransition(previous, next).kind).toBe("position");
  });

  it("does not leak a cached element column across distinct frames", () => {
    // Reusing a frame as `previous` after it was `next` must compare against
    // the NEW counterpart's elements, not a stale cached pairing.
    const a = buildFrame([{ x: 0, y: 0, z: 0, element: "C" }]);
    const b = buildFrame([{ x: 0.1, y: 0, z: 0, element: "C" }]);
    const c = buildFrame([{ x: 0.2, y: 0, z: 0, element: "N" }]);
    expect(classifyFrameTransition(a, b).kind).toBe("position"); // C vs C
    expect(classifyFrameTransition(b, c).kind).toBe("full"); // C vs N
  });

  it("returns position when only coordinates change", () => {
    const previous = buildFrame(
      [
        { x: 0, y: 0, z: 0, element: "C" },
        { x: 1, y: 0, z: 0, element: "H" },
      ],
      [{ i: 0, j: 1, order: 1 }],
    );
    const next = buildFrame(
      [
        { x: 0.2, y: 0.1, z: 0, element: "C" },
        { x: 1.2, y: 0.1, z: 0, element: "H" },
      ],
      [{ i: 0, j: 1, order: 1 }],
    );
    const decision = classifyFrameTransition(previous, next);
    expect(decision.kind).toBe("position");
  });

  it("full-rebuilds playback only when the user enabled Create bonds", () => {
    const previous = buildFrame([
      { x: 0.2, y: 0, z: 0, element: "C" },
      { x: 1.5, y: 0, z: 0, element: "C" },
    ]);
    const next = buildFrame([
      { x: 0.3, y: 0, z: 0, element: "C" },
      { x: 1.6, y: 0, z: 0, element: "C" },
    ]);
    const decision = classifyFrameTransition(previous, next);
    expect(decision.kind).toBe("position");
    expect(resolvePlaybackChangeKind(decision, false)).toBe("position");
    expect(resolvePlaybackChangeKind(decision, true)).toBe("full");
  });

  it("classifies origin-sentinel occupancy changes as full, including reverse", () => {
    const f0 = buildFrame([
      { x: 1.4, y: 0, z: 0, element: "C" },
      { x: 2.8, y: 0, z: 0, element: "C" },
      { x: 0, y: 0, z: 0, element: "C" },
      { x: 0, y: 0, z: 0, element: "C" },
      { x: 0, y: 0, z: 0, element: "C" },
      { x: 0, y: 0, z: 0, element: "C" },
    ]);
    const f1 = buildFrame([
      { x: 1.4, y: 0, z: 0, element: "C" },
      { x: 2.8, y: 0, z: 0, element: "C" },
      { x: 4.2, y: 0, z: 0, element: "C" },
      { x: 5.6, y: 0, z: 0, element: "C" },
      { x: 0, y: 0, z: 0, element: "C" },
      { x: 0, y: 0, z: 0, element: "C" },
    ]);
    const forward = classifyFrameTransition(f0, f1);
    expect(forward.kind).toBe("full");
    expect(forward.reasons.join(" ")).toMatch(/Occupancy changed: 2 -> 4/);
    const reverse = classifyFrameTransition(f1, f0);
    expect(reverse.kind).toBe("full");
    expect(reverse.reasons.join(" ")).toMatch(/Occupancy changed: 4 -> 2/);
  });
});

describe("classifyFrameTransition with store section updates", () => {
  const water = (dx: number): AtomSpec[] => [
    { x: 0 + dx, y: 0, z: 0, element: "O" },
    { x: 1 + dx, y: 0, z: 0, element: "H" },
    { x: 2 + dx, y: 0, z: 0, element: "H" },
  ];
  const bonds: BondSpec[] = [
    { i: 0, j: 1, order: 1 },
    { i: 0, j: 2, order: 1 },
  ];
  const updates = (atoms: number, extra: Record<string, number> = {}) =>
    new Map<string, number>([["atoms", atoms], ...Object.entries(extra)]);

  it("keeps a position pass when only the atoms section updated", () => {
    // Elements differ on purpose: the index says topology is unchanged, so
    // the O(N) element compare must not even run.
    const previous = buildFrame(water(0), bonds);
    const next = buildFrame(
      water(1).map((a) => ({ ...a, element: "X" })),
      bonds,
    );
    const decision = classifyFrameTransition(previous, next, {
      previous: updates(4, { bonds: 1 }),
      next: updates(5, { bonds: 1 }),
    });
    expect(decision.kind).toBe("position");
    expect(decision.reasons[0]).toMatch(/Store index/);
  });

  it("rebuilds when a topology section's update id changed", () => {
    const previous = buildFrame(water(0), bonds);
    const next = buildFrame(water(1), bonds);
    const decision = classifyFrameTransition(previous, next, {
      previous: updates(4, { bonds: 1 }),
      next: updates(5, { bonds: 2 }),
    });
    expect(decision.kind).toBe("full");
    expect(decision.reasons[0]).toMatch(/bonds block updated \(1 -> 2\)/);
  });

  it("rebuilds when a section appears or disappears", () => {
    const previous = buildFrame(water(0), bonds);
    const next = buildFrame(water(1), bonds);
    expect(
      classifyFrameTransition(previous, next, {
        previous: updates(0),
        next: updates(1, { angles: 0 }),
      }).kind,
    ).toBe("full");
    expect(
      classifyFrameTransition(previous, next, {
        previous: updates(0, { angles: 0 }),
        next: updates(1),
      }).kind,
    ).toBe("full");
  });

  it("still rebuilds on an atom-count change even with a quiet index", () => {
    const previous = buildFrame(water(0), bonds);
    const next = buildFrame(water(1).slice(0, 2), bonds);
    const decision = classifyFrameTransition(previous, next, {
      previous: updates(4, { bonds: 1 }),
      next: updates(5, { bonds: 1 }),
    });
    expect(decision.kind).toBe("full");
    expect(decision.reasons[0]).toMatch(/atom count changed/);
  });

  it("falls back to value compares when either side has no index", () => {
    const previous = buildFrame(water(0), bonds);
    const next = buildFrame(
      water(1).map((a) => ({ ...a, element: "X" })),
      bonds,
    );
    const decision = classifyFrameTransition(previous, next, {
      previous: undefined,
      next: updates(5, { bonds: 1 }),
    });
    expect(decision.kind).toBe("full");
    expect(decision.reasons[0]).toMatch(/species changed/);
  });
});
