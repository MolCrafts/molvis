import { fillAtomicNumbers } from "@molcrafts/molvis-core/molrs";
/**
 * Optimize runners: L-BFGS (molrs force fields) and damped soft springs.
 * Preflight / pairing / error text live in {@link ./assess}.
 */

import {
  type Box,
  type Frame,
  type Lbfgs,
  Mmff94sTypifier,
  Mmff94Typifier,
  NDArray,
  type OptimizationReport,
  PotentialCompiler,
  UffTypifier,
} from "@molcrafts/molvis-core/molrs";
import { LbfgsNeighborStrategy } from "../algo/neighbor_list";
import { shouldDrawBox } from "../io/box_presence";
import {
  safeFree,
  yieldForPaint,
  yieldToUi as yieldUi,
} from "../utils/yield_ui";
import {
  assessFrameForOptimize,
  assessOptimizeSize,
  defaultOptimizeReportEvery,
  formatForceFieldSetupError,
  formatLbfgsRunError,
  isWasmPanic,
  type OptimizeStatusCallback,
  type PotentialKind,
  packCoords,
} from "./assess";

export interface DampedOptimizeInput {
  /** Flat xyz, length 3n. Mutated in place. */
  coords: Float64Array;
  /** Borrowed cell for minimum-image forces. Coordinates stay unwrapped. */
  box?: Box;
  elements: readonly string[];
  /** Bond endpoints as dense atom indices. */
  bonds: ReadonlyArray<readonly [number, number]>;
  /** Bond order ≥ 1; defaults to 1 when omitted. */
  orders?: ReadonlyArray<number>;
  /** Atom indices that must not move. */
  fixed?: ReadonlySet<number> | readonly number[];
  /** Soft spring only; use runLbfgsOptimize for molrs force fields. */
  potential?: "soft";
  maxSteps?: number;
  /** Max per-atom force magnitude to stop (internal energy units / Å). */
  forceTol?: number;
  /**
   * Invoke every `reportEvery` steps (and on the last step). When omitted,
   * reports every step.
   */
  reportEvery?: number;
  /** Optional abort check — return true to stop. */
  shouldCancel?: () => boolean;
  /** Status-bar beats between steps (soft path). */
  onStatus?: OptimizeStatusCallback;
}

export interface OptimizeStep {
  step: number;
  energy: number;
  maxForce: number;
  converged: boolean;
  cancelled: boolean;
  /** Same buffer as input.coords (mutated). */
  coords: Float64Array;
}

export interface OptimizeResult {
  steps: number;
  energy: number;
  maxForce: number;
  converged: boolean;
  cancelled: boolean;
  coords: Float64Array;
}

interface MethodPreset {
  kBond: number;
  kAngle: number;
  kNb: number;
  dt: number;
  damping: number;
}

/** Spring stiffness presets for the client-side `soft` relaxer only. */
const PRESETS: Record<"soft", MethodPreset> = {
  soft: { kBond: 40, kAngle: 8, kNb: 0.6, dt: 0.04, damping: 0.92 },
};

/** Covalent radii (Å) for common elements — Pyykkö & Atsumi style shortcuts. */
const COVALENT: Record<string, number> = {
  H: 0.31,
  C: 0.76,
  N: 0.71,
  O: 0.66,
  F: 0.57,
  P: 1.07,
  S: 1.05,
  Cl: 1.02,
  Br: 1.2,
  I: 1.39,
  B: 0.84,
  Si: 1.11,
  Se: 1.2,
  Li: 1.28,
  Na: 1.66,
  K: 2.03,
  Mg: 1.41,
  Ca: 1.76,
  Fe: 1.32,
  Zn: 1.22,
  Cu: 1.32,
};

function radiusOf(el: string): number {
  const key = el.trim();
  if (!key) return 0.77;
  return (
    COVALENT[key] ??
    COVALENT[key[0].toUpperCase() + key.slice(1).toLowerCase()] ??
    0.77
  );
}

function idealBondLength(elI: string, elJ: string, order: number): number {
  const base = radiusOf(elI) + radiusOf(elJ);
  const o = Number.isFinite(order) && order > 0 ? order : 1;
  // Slightly shorter for higher bond order.
  return base * (1 - 0.08 * Math.min(o - 1, 2));
}

function buildAngles(
  n: number,
  bonds: ReadonlyArray<readonly [number, number]>,
): Array<[number, number, number]> {
  const adj: number[][] = Array.from({ length: n }, () => []);
  for (const [i, j] of bonds) {
    if (i < 0 || j < 0 || i >= n || j >= n || i === j) continue;
    adj[i].push(j);
    adj[j].push(i);
  }
  const angles: Array<[number, number, number]> = [];
  for (let j = 0; j < n; j++) {
    const nbr = adj[j];
    for (let a = 0; a < nbr.length; a++) {
      for (let b = a + 1; b < nbr.length; b++) {
        angles.push([nbr[a], j, nbr[b]]);
      }
    }
  }
  return angles;
}

function is1_2or1_3(
  i: number,
  j: number,
  bonded: Set<string>,
  adj: number[][],
): boolean {
  const key = i < j ? `${i}-${j}` : `${j}-${i}`;
  if (bonded.has(key)) return true;
  for (const mid of adj[i]) {
    if (mid === j) return true;
    const k2 = mid < j ? `${mid}-${j}` : `${j}-${mid}`;
    if (bonded.has(k2)) return true;
  }
  return false;
}

/** Packed pair vectors. Let MolWASM choose the image for each displacement. */
function softDisplacements(
  coords: Float64Array,
  box: Box | undefined,
  count: number,
  from: (pair: number) => number,
  to: (pair: number) => number,
): Float64Array {
  const vectors = new Float64Array(3 * count);
  for (let p = 0; p < count; p++) {
    const i = 3 * from(p);
    const j = 3 * to(p);
    vectors[3 * p] = coords[j] - coords[i];
    vectors[3 * p + 1] = coords[j + 1] - coords[i + 1];
    vectors[3 * p + 2] = coords[j + 2] - coords[i + 2];
  }
  if (!box || !count) return vectors;
  const shape = Uint32Array.of(count, 3);
  const zero = new NDArray(shape);
  const raw = NDArray.from(vectors, shape);
  try {
    const delta = box.delta(zero, raw, true);
    try {
      vectors.set(delta.toTypedArray());
    } finally {
      delta.free();
    }
  } finally {
    raw.free();
    zero.free();
  }
  return vectors;
}

function forceEnergy(
  coords: Float64Array,
  n: number,
  elements: readonly string[],
  bonds: ReadonlyArray<readonly [number, number]>,
  orders: ReadonlyArray<number> | undefined,
  angles: Array<[number, number, number]>,
  adj: number[][],
  bonded: Set<string>,
  free: boolean[],
  preset: MethodPreset,
  fx: Float64Array,
  fy: Float64Array,
  fz: Float64Array,
  box?: Box,
): { energy: number; maxForce: number } {
  fx.fill(0);
  fy.fill(0);
  fz.fill(0);
  let energy = 0;

  // Bonds
  const bondVectors = softDisplacements(
    coords,
    box,
    bonds.length,
    (b) => bonds[b][0],
    (b) => bonds[b][1],
  );
  for (let b = 0; b < bonds.length; b++) {
    const i = bonds[b][0];
    const j = bonds[b][1];
    if (i < 0 || j < 0 || i >= n || j >= n || i === j) continue;
    const dx = bondVectors[3 * b];
    const dy = bondVectors[3 * b + 1];
    const dz = bondVectors[3 * b + 2];
    const r = Math.hypot(dx, dy, dz);
    if (r < 1e-8) continue;
    const r0 = idealBondLength(elements[i], elements[j], orders?.[b] ?? 1);
    const dr = r - r0;
    energy += 0.5 * preset.kBond * dr * dr;
    const f = (preset.kBond * dr) / r;
    const fxb = f * dx;
    const fyb = f * dy;
    const fzb = f * dz;
    if (free[i]) {
      fx[i] += fxb;
      fy[i] += fyb;
      fz[i] += fzb;
    }
    if (free[j]) {
      fx[j] -= fxb;
      fy[j] -= fyb;
      fz[j] -= fzb;
    }
  }

  // Angles (target 109.5° for tetrahedral-ish, 120° for 3-coord, 180° for 2-linear)
  const center = (a: number) => angles[a][1];
  const ji = softDisplacements(
    coords,
    box,
    angles.length,
    center,
    (a) => angles[a][0],
  );
  const jk = softDisplacements(
    coords,
    box,
    angles.length,
    center,
    (a) => angles[a][2],
  );
  for (let a = 0; a < angles.length; a++) {
    const [i, j, k] = angles[a];
    const vix = ji[3 * a];
    const viy = ji[3 * a + 1];
    const viz = ji[3 * a + 2];
    const vkx = jk[3 * a];
    const vky = jk[3 * a + 1];
    const vkz = jk[3 * a + 2];
    const ri = Math.hypot(vix, viy, viz);
    const rk = Math.hypot(vkx, vky, vkz);
    if (ri < 1e-8 || rk < 1e-8) continue;
    const cos = Math.max(
      -1,
      Math.min(1, (vix * vkx + viy * vky + viz * vkz) / (ri * rk)),
    );
    const theta = Math.acos(cos);
    const degree = adj[j].length;
    const theta0 =
      degree <= 2 ? Math.PI : degree === 3 ? (2 * Math.PI) / 3 : 1.910633;
    const dTheta = theta - theta0;
    energy += 0.5 * preset.kAngle * dTheta * dTheta;
    // Soft Cartesian forces along the plane normal cross products.
    const sin = Math.sin(theta);
    if (sin < 1e-6) continue;
    const fmag = (preset.kAngle * dTheta) / sin;
    // d(cos)/d vi ~ (vk/|vk| - cos * vi/|vi|) / |vi|
    const cix = (vkx / rk - cos * (vix / ri)) / ri;
    const ciy = (vky / rk - cos * (viy / ri)) / ri;
    const ciz = (vkz / rk - cos * (viz / ri)) / ri;
    const ckx = (vix / ri - cos * (vkx / rk)) / rk;
    const cky = (viy / ri - cos * (vky / rk)) / rk;
    const ckz = (viz / ri - cos * (vkz / rk)) / rk;
    // Force is -dE/dx = -k*dTheta * dTheta/dx; dTheta/dcos = -1/sin
    // so -k*dTheta*(-1/sin)*dcos = (k*dTheta/sin)*dcos = fmag * dcos
    if (free[i]) {
      fx[i] += fmag * cix;
      fy[i] += fmag * ciy;
      fz[i] += fmag * ciz;
    }
    if (free[k]) {
      fx[k] += fmag * ckx;
      fy[k] += fmag * cky;
      fz[k] += fmag * ckz;
    }
    if (free[j]) {
      fx[j] -= fmag * (cix + ckx);
      fy[j] -= fmag * (ciy + cky);
      fz[j] -= fmag * (ciz + ckz);
    }
  }

  // Soft nonbonded repulsion (exclude 1-2 / 1-3)
  // Batch one row at a time to avoid storing all N(N-1)/2 displacements.
  for (let i = 0; i < n - 1; i++) {
    const row = box
      ? softDisplacements(
          coords,
          box,
          n - i - 1,
          () => i,
          (p) => i + 1 + p,
        )
      : undefined;
    for (let j = i + 1; j < n; j++) {
      if (is1_2or1_3(i, j, bonded, adj)) continue;
      const ix = i * 3;
      const jx = j * 3;
      const offset = 3 * (j - i - 1);
      const dx = row ? row[offset] : coords[jx] - coords[ix];
      const dy = row ? row[offset + 1] : coords[jx + 1] - coords[ix + 1];
      const dz = row ? row[offset + 2] : coords[jx + 2] - coords[ix + 2];
      const r2 = dx * dx + dy * dy + dz * dz;
      const sigma = 0.9 * (radiusOf(elements[i]) + radiusOf(elements[j]));
      const cut = sigma * 1.6;
      if (r2 > cut * cut || r2 < 1e-12) continue;
      const r = Math.sqrt(r2);
      // Soft wall: k/2 * (sigma - r)^2 for r < sigma
      if (r >= sigma) continue;
      const dr = sigma - r;
      energy += 0.5 * preset.kNb * dr * dr;
      const f = (preset.kNb * dr) / r;
      const fxb = f * dx;
      const fyb = f * dy;
      const fzb = f * dz;
      if (free[i]) {
        fx[i] -= fxb;
        fy[i] -= fyb;
        fz[i] -= fzb;
      }
      if (free[j]) {
        fx[j] += fxb;
        fy[j] += fyb;
        fz[j] += fzb;
      }
    }
  }

  let maxForce = 0;
  for (let i = 0; i < n; i++) {
    if (!free[i]) continue;
    const mag = Math.hypot(fx[i], fy[i], fz[i]);
    if (mag > maxForce) maxForce = mag;
  }
  return { energy, maxForce };
}

/**
 * Client-side damped steepest-descent soft spring relaxer (potential `soft` + optimizer `damped`).
 * Mutates `input.coords`. Real force fields use
 * {@link runLbfgsOptimize} (Typifier → Lbfgs).
 */
export async function runDampedOptimize(
  input: DampedOptimizeInput,
  onStep?: (step: OptimizeStep) => void | Promise<void>,
): Promise<OptimizeResult> {
  const coords = input.coords;
  const n = input.elements.length;
  if (coords.length < n * 3) {
    throw new Error(`coords length ${coords.length} < 3 * nAtoms (${n})`);
  }
  if (n === 0) {
    return {
      steps: 0,
      energy: 0,
      maxForce: 0,
      converged: true,
      cancelled: false,
      coords,
    };
  }

  const potential = input.potential ?? "soft";
  if (potential !== "soft") {
    throw new Error(
      `runDampedOptimize only accepts potential 'soft' (got '${potential}'); ` +
        `use runLbfgsOptimize for UFF/MMFF`,
    );
  }
  const sizeRisk = assessOptimizeSize(n, "soft");
  if (sizeRisk.level === "soft_block" || sizeRisk.level === "hard_block") {
    throw new Error(sizeRisk.message);
  }
  const preset = PRESETS.soft;
  const box =
    shouldDrawBox(input.box) && input.box.pbc().some(Boolean)
      ? input.box
      : undefined;
  const maxSteps = Math.max(1, Math.floor(input.maxSteps ?? 200));
  const forceTol = Math.max(1e-6, input.forceTol ?? 0.05);
  const reportEvery = Math.max(
    1,
    Math.floor(input.reportEvery ?? defaultOptimizeReportEvery(n, "soft")),
  );
  input.onStatus?.({
    phase: "minimize",
    message: `Soft relax… step 0/${maxSteps}`,
    progress: 0,
    step: 0,
    maxSteps,
  });

  const fixed = new Set<number>(
    input.fixed instanceof Set ? input.fixed : (input.fixed ?? []),
  );
  const free = Array.from({ length: n }, (_, i) => !fixed.has(i));

  const adj: number[][] = Array.from({ length: n }, () => []);
  const bonded = new Set<string>();
  for (const [i, j] of input.bonds) {
    if (i < 0 || j < 0 || i >= n || j >= n || i === j) continue;
    adj[i].push(j);
    adj[j].push(i);
    bonded.add(i < j ? `${i}-${j}` : `${j}-${i}`);
  }
  const angles = buildAngles(n, input.bonds);

  const fx = new Float64Array(n);
  const fy = new Float64Array(n);
  const fz = new Float64Array(n);
  const vx = new Float64Array(n);
  const vy = new Float64Array(n);
  const vz = new Float64Array(n);

  let energy = 0;
  let maxForce = 0;
  let converged = false;
  let cancelled = false;
  let stepsDone = 0;

  for (let step = 1; step <= maxSteps; step++) {
    if (input.shouldCancel?.()) {
      cancelled = true;
      stepsDone = step - 1;
      break;
    }

    const fe = forceEnergy(
      coords,
      n,
      input.elements,
      input.bonds,
      input.orders,
      angles,
      adj,
      bonded,
      free,
      preset,
      fx,
      fy,
      fz,
      box,
    );
    energy = fe.energy;
    maxForce = fe.maxForce;
    stepsDone = step;

    if (maxForce < forceTol) {
      converged = true;
      if (onStep) {
        await onStep({
          step,
          energy,
          maxForce,
          converged: true,
          cancelled: false,
          coords,
        });
      }
      break;
    }

    const dt = preset.dt;
    const damp = preset.damping;
    for (let i = 0; i < n; i++) {
      if (!free[i]) continue;
      vx[i] = damp * vx[i] + dt * fx[i];
      vy[i] = damp * vy[i] + dt * fy[i];
      vz[i] = damp * vz[i] + dt * fz[i];
      // Cap per-step displacement for stability.
      const speed = Math.hypot(vx[i], vy[i], vz[i]);
      const maxStep = 0.15;
      const scale = speed > maxStep ? maxStep / speed : 1;
      coords[i * 3] += scale * vx[i] * dt;
      coords[i * 3 + 1] += scale * vy[i] * dt;
      coords[i * 3 + 2] += scale * vz[i] * dt;
    }

    if (step % reportEvery === 0 || step === maxSteps) {
      input.onStatus?.({
        phase: "minimize",
        message: `Soft relax… step ${step}/${maxSteps}`,
        progress: Math.round((step / maxSteps) * 100),
        step,
        maxSteps,
      });
      if (onStep) {
        await onStep({
          step,
          energy,
          maxForce,
          converged: false,
          cancelled: false,
          coords,
        });
      }
      await yieldUi();
    }
  }

  if (!cancelled && !converged) {
    const fe = forceEnergy(
      coords,
      n,
      input.elements,
      input.bonds,
      input.orders,
      angles,
      adj,
      bonded,
      free,
      preset,
      fx,
      fy,
      fz,
      box,
    );
    energy = fe.energy;
    maxForce = fe.maxForce;
  }

  return {
    steps: stepsDone,
    energy,
    maxForce,
    converged,
    cancelled,
    coords,
  };
}

export interface LbfgsOptimizeInput {
  /** Working Frame with atoms.x/y/z and bonds (atomi/atomj). Mutated in place. */
  frame: Frame;
  potential: "uff" | "mmff94" | "mmff94s";
  maxSteps?: number;
  forceTol?: number;
  fixed?: ReadonlySet<number> | readonly number[];
  /**
   * L-BFGS steps per chunk so the UI can stream coords. Defaults scale with
   * atom count. Each chunk re-typifies (topology is fixed; cost is acceptable
   * for interactive molecules).
   */
  reportEvery?: number;
  shouldCancel?: () => boolean;
  /** Status-bar beats during typify / potentials / L-BFGS chunks. */
  onStatus?: OptimizeStatusCallback;
}

function readPackedCoords(frame: Frame): {
  n: number;
  coords: Float64Array;
} {
  const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
  if (!atoms || atoms.nRows === 0) {
    return { n: 0, coords: new Float64Array(0) };
  }
  const n = atoms.nRows;
  const x = atoms.copy("x") as Float64Array;
  const y = atoms.copy("y") as Float64Array;
  const z = atoms.copy("z") as Float64Array;
  if (!x || !y || !z) {
    throw new Error("atoms lost x/y/z coordinates");
  }
  return { n, coords: packCoords(x, y, z) };
}

/** Copy atoms.x/y/z from `src` into `dst` (same atom count). */
function copyCoords(src: Frame, dst: Frame): void {
  const s = src.has("atoms") ? src.get("atoms") : undefined;
  const d = dst.has("atoms") ? dst.get("atoms") : undefined;
  if (!s || !d) throw new Error("copyCoords: missing atoms block");
  const x = s.copy("x") as Float64Array;
  const y = s.copy("y") as Float64Array;
  const z = s.copy("z") as Float64Array;
  if (!x || !y || !z) throw new Error("copyCoords: missing x/y/z");
  d.set("x", x);
  d.set("y", y);
  d.set("z", z);
}

/**
 * Build a typifier for the named potential — mirrors native
 * `UffTypifier::new()` / `Mmff94Typifier::new()` / `Mmff94sTypifier::new()`.
 */
function newTypifier(
  potential: "mmff94" | "mmff94s" | "uff",
): UffTypifier | Mmff94Typifier | Mmff94sTypifier {
  switch (potential) {
    case "uff":
      return new UffTypifier();
    case "mmff94":
      return new Mmff94Typifier();
    case "mmff94s":
      return new Mmff94sTypifier();
  }
}

/** A compiler of the force field `typifier` assigned. */
function newCompiler(
  typifier: ReturnType<typeof newTypifier>,
): PotentialCompiler {
  const forcefield = typifier.forcefield();
  try {
    return new PotentialCompiler(forcefield);
  } finally {
    forcefield.free();
  }
}

/**
 * Fail fast with detailed panel-grade messages before molrs typify.
 * Uses the same rules as {@link assessFrameForOptimize}.
 */
function assertElementsForTypify(
  frame: Frame,
  potential: PotentialKind | string,
): void {
  const assessment = assessFrameForOptimize(frame, potential);
  if (assessment.level === "block") {
    throw new Error(assessment.message);
  }
}

/**
 * Real force-field L-BFGS via molrs WASM:
 *
 * ```
 * typed    = typifier.typify(frame)       // terms, special pairs, types
 * compiler = new PotentialCompiler(typifier.forcefield())
 * strategy = LbfgsNeighborStrategy.forMethod(potential, N, { hasPeriodicBox })
 * // each chunk:
 * prep = strategy.prepare(typed)
 * opt  = prep.createLbfgs(compiler, typed, fmax)  // compileOver brute-force or cell-list pairs
 * ```
 *
 * Mutates `input.frame` coordinates. Rebuilds the neighbour pairs, and the
 * potentials over them, each chunk.
 */
export async function runLbfgsOptimize(
  input: LbfgsOptimizeInput,
  onStep?: (step: OptimizeStep) => void | Promise<void>,
): Promise<OptimizeResult> {
  const working = input.frame;
  const initial = readPackedCoords(working);
  if (initial.n === 0) {
    return {
      steps: 0,
      energy: 0,
      maxForce: 0,
      converged: true,
      cancelled: false,
      coords: initial.coords,
    };
  }

  const n = initial.n;
  const sizeRisk = assessOptimizeSize(n, input.potential);
  if (sizeRisk.level === "hard_block" || sizeRisk.level === "soft_block") {
    throw new Error(sizeRisk.message);
  }

  const maxSteps = Math.max(1, Math.floor(input.maxSteps ?? 200));
  const forceTol = Math.max(1e-8, input.forceTol ?? 0.05);
  const reportEvery = Math.max(
    1,
    Math.floor(
      input.reportEvery ?? defaultOptimizeReportEvery(n, input.potential),
    ),
  );

  // PBC policy = shouldDrawBox only. molrs reads frame.box whenever set; if
  // the product treats the cell as non-PBC, clear it on this owned working
  // copy so NeighborList (nonbonded) and the rest of LBFGS agree. HEAD/scene
  // are not mutated (we already work on a sink copy).
  const boxCopy = working.box;
  let hasPeriodicBox = false;
  let boxVolume: number | null = null;
  try {
    if (shouldDrawBox(boxCopy)) {
      hasPeriodicBox = true;
      boxVolume = boxCopy.volume();
    } else if (boxCopy) {
      working.box = undefined;
    }
  } finally {
    safeFree(boxCopy);
  }

  const neighborStrategy = LbfgsNeighborStrategy.forMethod(input.potential, n, {
    hasPeriodicBox,
    boxVolume,
  });

  const fixedList =
    input.fixed instanceof Set ? [...input.fixed] : [...(input.fixed ?? [])];
  const fixedArr =
    fixedList.length > 0
      ? Uint32Array.from(fixedList.filter((i) => i >= 0 && i < n))
      : null;

  // Partial setup handles — free on failure; on success reassigned to locals.
  let setupTypifier: ReturnType<typeof newTypifier> | null = null;
  let setupTyped: Frame | null = null;
  let setupCompiler: PotentialCompiler | null = null;
  try {
    input.onStatus?.({
      phase: "prepare",
      message: `Assigning ${String(input.potential).toUpperCase()} atom types (${n.toLocaleString()} atoms)…`,
    });
    await yieldForPaint();
    // Preflight: empty/"-"/"X" elements and MMFF-out-of-domain metals.
    assertElementsForTypify(working, input.potential);
    if (!working.get("atoms").has("atomic_number")) fillAtomicNumbers(working);
    setupTypifier = newTypifier(input.potential);
    setupTyped = setupTypifier.typify(working);
    // Typification rebuilds the molecule without its cell. Neighbor search
    // and potential compilation both read the typed frame's boundaries.
    if (hasPeriodicBox) setupTyped.box = working.box;
    await yieldUi();
    input.onStatus?.({
      phase: "prepare",
      message: `Building ${String(input.potential).toUpperCase()} force field…`,
    });
    await yieldForPaint();
    setupCompiler = newCompiler(setupTypifier);
    await yieldUi();
  } catch (err) {
    // Setup failed before the main finally — free any partial sink handles.
    safeFree(setupCompiler);
    safeFree(setupTyped);
    safeFree(setupTypifier);
    if (isWasmPanic(err)) {
      throw new Error(
        formatForceFieldSetupError(input.potential, "unreachable"),
      );
    }
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(formatForceFieldSetupError(input.potential, msg));
  }

  // Durable handles for the minimize phase (setup owns them until finally).
  if (!setupTypifier || !setupTyped || !setupCompiler) {
    throw new Error(
      formatForceFieldSetupError(input.potential, "incomplete typifier setup"),
    );
  }
  const typifier = setupTypifier;
  const typed = setupTyped;
  const compiler = setupCompiler;

  let totalSteps = 0;
  let energy = 0;
  let maxForce = Number.POSITIVE_INFINITY;
  let converged = false;
  let cancelled = false;
  let coords = initial.coords;

  try {
    input.onStatus?.({
      phase: "minimize",
      message: `Minimizing (${String(input.potential).toUpperCase()})… step 0/${maxSteps}`,
      step: 0,
      maxSteps,
    });
    await yieldForPaint();

    // Always rebuild spatial NL each chunk (pairs track moving coords).
    // Frontend never omits the list — always BruteForce or LinkedCell.
    while (totalSteps < maxSteps) {
      if (input.shouldCancel?.()) {
        cancelled = true;
        break;
      }

      const chunk = Math.min(reportEvery, maxSteps - totalSteps);
      let prep: ReturnType<LbfgsNeighborStrategy["prepare"]> | null = null;
      let opt: Lbfgs | null = null;
      let report: OptimizationReport | null = null;
      try {
        prep = neighborStrategy.prepare(typed);
        opt = prep.createLbfgs(compiler, typed, forceTol);
        report = opt.minimize(typed, chunk, fixedArr);
      } catch (err) {
        throw formatLbfgsRunError(input.potential, err, n);
      } finally {
        safeFree(opt);
        if (prep) prep.free();
      }

      if (!report) {
        throw formatLbfgsRunError(
          input.potential,
          "empty OptimizationReport",
          n,
        );
      }

      try {
        const took = Math.max(0, report.nSteps | 0);
        totalSteps += took > 0 ? took : chunk;
        energy = report.finalEnergy;
        maxForce = report.finalFmax;
        converged = report.converged;

        copyCoords(typed, working);
        coords = readPackedCoords(working).coords;

        // Prep used ~0–22%; leave headroom to 99 for finalize.
        const pct = Math.min(98, 22 + Math.round((totalSteps / maxSteps) * 76));
        input.onStatus?.({
          phase: "minimize",
          message: `Minimizing (${String(input.potential).toUpperCase()})… step ${totalSteps}/${maxSteps}`,
          progress: pct,
          step: totalSteps,
          maxSteps,
        });

        if (onStep) {
          await onStep({
            step: totalSteps,
            energy,
            maxForce,
            converged,
            cancelled: false,
            coords,
          });
        }

        if (converged || took === 0) {
          break;
        }
      } finally {
        safeFree(report);
      }

      await yieldUi();
    }
  } finally {
    safeFree(compiler);
    safeFree(typed);
    safeFree(typifier);
  }

  return {
    steps: totalSteps,
    energy,
    maxForce: Number.isFinite(maxForce) ? maxForce : 0,
    converged,
    cancelled,
    coords,
  };
}
