import { describe, expect, it } from "@rstest/core";
import type { Residue } from "../../../src/artist/ribbon/pdb_backbone";
import { assignSecondaryStructureAuto } from "../../../src/artist/ribbon/secondary_structure";

/**
 * Build a Residue array from CA coordinates only — `o` and other
 * backbone atoms aren't needed by the SS classifier (it's CA-driven).
 */
function rowsFromCA(
  coords: ReadonlyArray<[number, number, number]>,
): Residue[] {
  return coords.map((c, i) => ({
    chainId: "A",
    resSeq: i + 1,
    resName: "ALA",
    ca: {
      x: c[0],
      y: c[1],
      z: c[2],
      atomName: "CA",
      resName: "ALA",
      chainId: "A",
      resSeq: i + 1,
    },
    c: undefined,
    n: undefined,
    o: undefined,
    ss: "coil",
  }));
}

/**
 * Generate Cα positions for an idealised right-handed α helix.
 * Rise per residue = 1.5 Å, radius = 2.3 Å, 3.6 residues / turn.
 */
function idealAlphaHelixCAs(n: number): Array<[number, number, number]> {
  const rise = 1.5;
  const radius = 2.3;
  const dphi = (2 * Math.PI) / 3.6;
  const out: Array<[number, number, number]> = [];
  for (let i = 0; i < n; i++) {
    const phi = i * dphi;
    out.push([radius * Math.cos(phi), radius * Math.sin(phi), i * rise]);
  }
  return out;
}

/**
 * Generate Cα positions for an idealised extended β strand.
 * Real geometry: Cα-Cα ≈ 3.8 Å, bond angle θ ≈ 125°. With those
 * constraints the zig-zag stride along the strand axis is
 * 3.8·sin(62.5°) ≈ 3.37 Å and the amplitude is 3.8·cos(62.5°) ≈ 1.76 Å.
 * All points coplanar so virtual torsion is exactly ±180°.
 */
function idealBetaStrandCAs(n: number): Array<[number, number, number]> {
  const stride = 3.37;
  const amp = 1.76;
  const out: Array<[number, number, number]> = [];
  for (let i = 0; i < n; i++) {
    out.push([i * stride, (i % 2) * amp, 0]);
  }
  return out;
}

describe("assignSecondaryStructureAuto", () => {
  // Zhang-Skolnick needs the pairs (i..i+2, i+3, i+4) for every j in
  // [i-2, i], so residue i is classifiable only while `i + 4 < n`. The last
  // four residues of a segment therefore stay coil by construction — they
  // are not "unclassified noise", they are outside the window.
  const lastClassifiable = (n: number) => n - 5;

  it("matches deposited ranges by atom chain even for break-like IDs", () => {
    const rows = rowsFromCA(idealAlphaHelixCAs(2));
    rows[0].chainId = "A__brk2";
    rows[1].chainId = "A__brk1";
    if (!rows[1].ca) throw new Error("Missing Cα");
    rows[1].ca.chainId = "A__brk1";

    assignSecondaryStructureAuto(rows, [
      { chainId: "A", startResSeq: 1, endResSeq: 2, type: "helix" },
      { chainId: "A__brk1", startResSeq: 1, endResSeq: 2, type: "sheet" },
    ]);
    expect(rows.map((r) => r.ss)).toEqual(["helix", "sheet"]);
  });

  it("classifies an idealised α helix as helix in the interior", () => {
    const rows = rowsFromCA(idealAlphaHelixCAs(12));
    assignSecondaryStructureAuto(rows);

    const interior = rows.slice(2, lastClassifiable(12) + 1).map((r) => r.ss);
    expect(interior.length).toBeGreaterThan(0);
    expect(interior.every((s) => s === "helix")).toBe(true);
  });

  it("leaves the trailing residues of a helix unclassified", () => {
    const rows = rowsFromCA(idealAlphaHelixCAs(12));
    assignSecondaryStructureAuto(rows);

    // A short window must not vacuously match the first profile tested.
    const tail = rows.slice(lastClassifiable(12) + 1).map((r) => r.ss);
    expect(tail).toEqual(["coil", "coil", "coil", "coil"]);
  });

  it("classifies an extended β strand as sheet in the interior", () => {
    const rows = rowsFromCA(idealBetaStrandCAs(8));
    assignSecondaryStructureAuto(rows);
    const interior = rows.slice(2, lastClassifiable(8) + 1).map((r) => r.ss);
    expect(interior.length).toBeGreaterThan(0);
    expect(interior.every((s) => s === "sheet")).toBe(true);
  });

  it("never labels an unconstrained tail residue as helix", () => {
    // Regression: skipping out-of-range pairs instead of failing the match
    // made the last β residue come back as helix, because helix is the
    // first profile tested and nothing in its window was actually checked.
    const rows = rowsFromCA(idealBetaStrandCAs(8));
    assignSecondaryStructureAuto(rows);
    expect(rows.at(-1)?.ss).not.toBe("helix");
  });

  it("demotes single-residue helix noise to coil (run < MIN_HELIX_RUN)", () => {
    // 3 helical CAs surrounded by extended geometry — too short to
    // count as helix.
    const helix3 = idealAlphaHelixCAs(3);
    const strand = idealBetaStrandCAs(3).map(
      ([x, y, z]) => [x + 100, y, z] as [number, number, number],
    );
    const rows = rowsFromCA([...strand, ...helix3, ...strand]);
    assignSecondaryStructureAuto(rows);
    // No row should be marked helix.
    expect(rows.find((r) => r.ss === "helix")).toBeUndefined();
  });

  it("does not extend SS runs across chain boundaries", () => {
    // Two short helices, one per chain — each below MIN_HELIX_RUN
    // when considered alone, so neither should survive the smoothing.
    const half = idealAlphaHelixCAs(3);
    const rows: Residue[] = [];
    for (let i = 0; i < half.length; i++) {
      const c = half[i];
      rows.push({
        chainId: "A",
        resSeq: i + 1,
        resName: "ALA",
        ca: {
          x: c[0],
          y: c[1],
          z: c[2],
          atomName: "CA",
          resName: "ALA",
          chainId: "A",
          resSeq: i + 1,
        },
        c: undefined,
        n: undefined,
        o: undefined,
        ss: "coil",
      });
    }
    for (let i = 0; i < half.length; i++) {
      const c = half[i];
      rows.push({
        chainId: "B",
        resSeq: i + 1,
        resName: "ALA",
        ca: {
          x: c[0] + 50,
          y: c[1],
          z: c[2],
          atomName: "CA",
          resName: "ALA",
          chainId: "B",
          resSeq: i + 1,
        },
        c: undefined,
        n: undefined,
        o: undefined,
        ss: "coil",
      });
    }
    assignSecondaryStructureAuto(rows);
    expect(rows.every((r) => r.ss === "coil")).toBe(true);
  });
});
