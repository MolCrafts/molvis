import { describe, expect, it } from "@rstest/core";
import "../../setup_wasm";
import type {
  BackboneAtom,
  Residue,
} from "../../../src/artist/ribbon/backbone";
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

type Vec3 = [number, number, number];

/**
 * The atom bonded to `c` at `length` Å, angle b–c–new `angle`° and dihedral
 * a–b–c–new `torsion`° (natural extension reference frame).
 */
function place(
  a: Vec3,
  b: Vec3,
  c: Vec3,
  length: number,
  angle: number,
  torsion: number,
): Vec3 {
  const sub = (p: Vec3, q: Vec3): Vec3 => [
    p[0] - q[0],
    p[1] - q[1],
    p[2] - q[2],
  ];
  const unit = (p: Vec3): Vec3 => {
    const l = Math.hypot(...p);
    return [p[0] / l, p[1] / l, p[2] / l];
  };
  const cross = (p: Vec3, q: Vec3): Vec3 => [
    p[1] * q[2] - p[2] * q[1],
    p[2] * q[0] - p[0] * q[2],
    p[0] * q[1] - p[1] * q[0],
  ];
  const bc = unit(sub(c, b));
  const n = unit(cross(sub(b, a), bc));
  const m = cross(n, bc);
  const [theta, tau] = [angle, torsion].map((d) => (d * Math.PI) / 180);
  const d = [
    -length * Math.cos(theta),
    length * Math.sin(theta) * Math.cos(tau),
    length * Math.sin(theta) * Math.sin(tau),
  ];
  return [0, 1, 2].map(
    (k) => c[k] + d[0] * bc[k] + d[1] * m[k] + d[2] * n[k],
  ) as Vec3;
}

/** An ideal α helix with full backbone: φ −57.8°, ψ −47°, ω 180°. */
function fullBackboneHelix(len: number): Residue[] {
  const atom = (p: Vec3, atomName: string, resSeq: number): BackboneAtom => ({
    x: p[0],
    y: p[1],
    z: p[2],
    atomName,
    resName: "ALA",
    chainId: "A",
    resSeq,
  });
  let n: Vec3 = [0, 0, 0];
  let ca: Vec3 = [1.458, 0, 0];
  const t = (111.2 * Math.PI) / 180;
  let c: Vec3 = [ca[0] - 1.525 * Math.cos(t), 1.525 * Math.sin(t), 0];
  const rows: Residue[] = [];
  for (let i = 0; i < len; i++) {
    const o = place(n, ca, c, 1.231, 120.5, 133);
    rows.push({
      chainId: "A",
      resSeq: i + 1,
      resName: "ALA",
      n: atom(n, "N", i + 1),
      ca: atom(ca, "CA", i + 1),
      c: atom(c, "C", i + 1),
      o: atom(o, "O", i + 1),
      ss: "coil",
    });
    const nextN = place(n, ca, c, 1.329, 116.2, -47);
    const nextCa = place(ca, c, nextN, 1.458, 121.7, 180);
    const nextC = place(c, nextN, nextCa, 1.525, 111.2, -57.8);
    [n, ca, c] = [nextN, nextCa, nextC];
  }
  return rows;
}

describe("assignSecondaryStructureAuto with a full backbone", () => {
  it("runs DSSP: every residue of an ideal α helix but the two ends", () => {
    const rows = fullBackboneHelix(12);
    expect(assignSecondaryStructureAuto(rows)).toBe("dssp");
    expect(rows.map((r) => r.ss)).toEqual([
      "coil",
      ...Array(10).fill("helix"),
      "coil",
    ]);
  });

  it("takes what the file states over DSSP", () => {
    const letters = ["", "T", "E", "B", "H", "G", "I", "", "", "", "", ""];
    const rows = fullBackboneHelix(12).map((r, i) => ({
      ...r,
      stated: letters[i],
    }));
    expect(assignSecondaryStructureAuto(rows)).toBe("model");
    expect(rows.map((r) => r.ss)).toEqual([
      "coil",
      "coil",
      "sheet",
      "sheet",
      "helix",
      "helix",
      "helix",
      ...Array(5).fill("coil"),
    ]);
  });

  it("computes the residues of a file that states none beside one that does", () => {
    const stated = fullBackboneHelix(12).map((r) => ({
      ...r,
      chainId: "B",
      stated: "",
    }));
    const rows = [...fullBackboneHelix(12), ...stated];
    expect(assignSecondaryStructureAuto(rows)).toBe("dssp");
    expect(rows.slice(1, 11).every((r) => r.ss === "helix")).toBe(true);
    expect(rows.slice(12).every((r) => r.ss === "coil")).toBe(true);
  });
});
