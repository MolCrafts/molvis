/**
 * Worker-side optimize pipeline — pure molrs + stage geometry helpers.
 * No Babylon, no DOM, no MolvisApp.
 */

import { AtomSpecies } from "@molcrafts/molvis-core";
import {
  addHydrogens,
  Block,
  BondPerception,
  Box,
  Cell,
  Frame,
  fillAtomicNumbers,
} from "@molcrafts/molvis-core/molrs";
import { shouldDrawBox } from "../io/box_presence";
import { BOND_TYPE_SINGLE, setBondTopology } from "../utils/bond_order";
import { safeFree } from "../utils/yield_ui";
import {
  assessOptimizeSize,
  formatOptimizeError,
  isMolrsPotential,
  isWasmPanic,
  type OptimizeStatus,
  packCoords,
  resolveOptimizePair,
  unpackCoords,
} from "./assess";
import { copyAtomColumns, copyBondColumns } from "./frame_columns";
import type {
  OptimizeJobPayload,
  OptimizeJobResult,
  OptimizeProgress,
} from "./protocol";
import {
  type OptimizeResult,
  runDampedOptimize,
  runLbfgsOptimize,
} from "./relax";

/** Progress → main thread (status bar + panel). */
export type JobProgressFn = (progress: OptimizeProgress) => void;
export type JobCancelFn = () => boolean;

function buildFrame(job: OptimizeJobPayload): Frame {
  const n = job.x.length;
  if (job.y.length !== n || job.z.length !== n || job.elements.length !== n) {
    throw new Error("Optimize job: x/y/z/elements length mismatch");
  }
  const { boxPbc = [true, true, true] } = job;
  if (
    !Array.isArray(boxPbc) ||
    boxPbc.length !== 3 ||
    boxPbc.some((flag) => typeof flag !== "boolean")
  ) {
    throw new Error(
      "Optimize job: boxPbc must contain three boolean flags [x, y, z]",
    );
  }
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", job.x);
  atoms.set("y", job.y);
  atoms.set("z", job.z);
  atoms.set("element", job.elements);
  frame.set("atoms", atoms);

  const nb = job.bondI.length;
  if (nb > 0) {
    if (job.bondJ.length !== nb) {
      throw new Error("Optimize job: bondI/bondJ length mismatch");
    }
    const bonds = new Block();
    const types = new Uint32Array(nb);
    const numbers = new Uint32Array(nb);
    for (let i = 0; i < nb; i++) {
      const t = job.bondType?.[i] ?? BOND_TYPE_SINGLE;
      types[i] = t;
      numbers[i] = t;
    }
    setBondTopology(bonds, job.bondI, job.bondJ, types, numbers);
    frame.set("bonds", bonds);
  }

  if (job.boxLengths && job.boxLengths.length >= 3) {
    // Real PBC cell only (main thread already filtered shouldDrawBox).
    const origin =
      job.boxOrigin && job.boxOrigin.length >= 3
        ? new Float64Array(job.boxOrigin)
        : new Float64Array([0, 0, 0]);
    // All three edges: cubing from `a` hides contacts across the short faces.
    // Triclinic is rejected upstream — the payload carries no tilts.
    const lengths = new Float64Array([
      job.boxLengths[0],
      job.boxLengths[1],
      job.boxLengths[2],
    ]);
    frame.box = new Box(Cell.lengths(lengths), origin, boxPbc);
  }

  fillAtomicNumbers(frame);
  return frame;
}

function materializeOwned(source: Frame, box = source.box): Frame {
  const { x, y, z, elements } = copyAtomColumns(source);
  const { bondI, bondJ, bondType } = copyBondColumns(source);
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", x);
  atoms.set("y", y);
  atoms.set("z", z);
  atoms.set("element", elements);
  frame.set("atoms", atoms);
  if (bondI.length > 0) {
    const bonds = new Block();
    const numbers = new Uint32Array(bondType);
    setBondTopology(bonds, bondI, bondJ, bondType, numbers);
    frame.set("bonds", bonds);
  }
  if (box) {
    frame.box = box;
  }
  fillAtomicNumbers(frame);
  return frame;
}

/**
 * Full heavy pipeline for one optimize job (runs inside the worker).
 * `onProgress` is posted to the main thread for status bar + panel.
 */
/**
 * Bonds for a force field that needs a topology: covalent radii when the
 * atoms carry species (an unknown element bonds as carbon), else a 1.8 Å
 * distance cutoff; molecules a packer parked at the origin take no part,
 * and only a drawn (real) cell is searched periodically.
 */
export function perceiveForceFieldBonds(frame: Frame): Frame {
  const hasSpecies =
    frame.has("atoms") && new AtomSpecies(frame.get("atoms")).has();
  const perception = hasSpecies
    ? BondPerception.covalent(1.2)
    : BondPerception.distance(1.8);
  try {
    return perception.bondFrame(frame, true, "C", shouldDrawBox(frame.box));
  } finally {
    perception.free();
  }
}

export async function runOptimizeJob(
  job: OptimizeJobPayload,
  onProgress?: JobProgressFn,
  shouldCancel?: JobCancelFn,
): Promise<OptimizeJobResult> {
  // Legality first: `damped` only pairs with `soft`, `lbfgs` with the force
  // fields. Running L-BFGS anyway and echoing back the requested optimizer
  // reports a run the caller never asked for.
  const pair = resolveOptimizePair(job.potential, job.optimizer);

  let hydrogensAdded = 0;

  const emit = (status: OptimizeStatus) =>
    onProgress?.({
      kind: "status",
      phase: status.phase,
      message: status.message,
      progress: status.progress,
      step: status.step,
      maxSteps: status.maxSteps,
    });

  const emitStep = (info: {
    step: number;
    maxSteps: number;
    energy: number;
    maxForce: number;
    converged: boolean;
  }) =>
    onProgress?.({
      kind: "step",
      step: info.step,
      maxSteps: info.maxSteps,
      energy: info.energy,
      maxForce: info.maxForce,
      converged: info.converged,
    });

  // Progress **before** any molrs work — buildFrame/perceive can take seconds
  // on large N; the UI must not sit on "Starting…" until they finish.
  emit({
    phase: "prepare",
    message: `Preparing ${job.elements.length.toLocaleString()} atoms…`,
  });

  let frame = buildFrame(job);

  try {
    // Bonds for force fields
    if (
      job.ensureBonds &&
      isMolrsPotential(job.potential) &&
      job.bondI.length === 0
    ) {
      const nAtoms = job.elements.length;
      emit({
        phase: "prepare",
        message:
          nAtoms > 5_000
            ? `Detecting bonds on ${nAtoms.toLocaleString()} atoms…`
            : "Detecting bonds…",
      });
      let perceived: Frame | null = null;
      try {
        perceived = perceiveForceFieldBonds(frame);
        const nBonds = perceived.has("bonds")
          ? perceived.get("bonds").nRows
          : 0;
        safeFree(frame);
        frame = materializeOwned(perceived);
        emit({
          phase: "prepare",
          message:
            nBonds === 0
              ? "No bonds found — continuing without bonds…"
              : `Found ${nBonds.toLocaleString()} bonds…`,
        });
      } catch (err) {
        const why = isWasmPanic(err)
          ? "internal error"
          : err instanceof Error
            ? err.message
            : String(err);
        emit({
          phase: "prepare",
          message: `Bond detection failed (${why}); continuing without bonds…`,
        });
      } finally {
        if (perceived) safeFree(perceived);
      }
    }

    if (job.addHydrogens) {
      emit({
        phase: "hydrogens",
        message: "Adding hydrogens…",
      });
      const before = copyAtomColumns(frame).n;
      let capped: Frame;
      try {
        capped = addHydrogens(frame);
      } catch (err) {
        safeFree(frame);
        throw new Error(formatOptimizeError(err));
      }
      const after = copyAtomColumns(capped).n;
      hydrogensAdded = Math.max(0, after - before);
      if (hydrogensAdded > 0) {
        // addHydrogens returns molecular data without the source box.
        const box = frame.box;
        safeFree(frame);
        frame = materializeOwned(capped, box);
        safeFree(capped);
        const risk = assessOptimizeSize(after, job.potential, {
          bondCount: copyBondColumns(frame).bondI.length,
        });
        if (risk.level === "hard_block" || risk.level === "soft_block") {
          safeFree(frame);
          throw new Error(
            `${risk.message} (+${hydrogensAdded} H — try turning off Add hydrogens.)`,
          );
        }
      } else {
        safeFree(capped);
      }
    }

    // Atoms entering minimize (input atoms + any capped hydrogens). Fixed for
    // the whole run: neither kernel adds or removes rows, so it is also the
    // atom count every coords beat describes.
    const minimizeAtomCount = copyAtomColumns(frame).n;

    {
      const risk = assessOptimizeSize(minimizeAtomCount, job.potential, {
        bondCount: copyBondColumns(frame).bondI.length,
      });
      if (risk.level === "hard_block" || risk.level === "soft_block") {
        safeFree(frame);
        throw new Error(risk.message);
      }
    }

    emit({
      phase: "minimize",
      message: `Minimizing (${String(job.potential).toUpperCase()})…`,
    });

    const fixed = [...job.fixedIndices];
    /**
     * Cooperative beat → main: the scalar step beat (status bar % + panel),
     * plus the geometry that drives the live canvas.
     *
     * `step.coords` is the kernel's working buffer, mutated in place on both
     * paths, so the beat carries `new Float64Array(...)` — a pass-through
     * would hand every beat the same array and the workload heartbeat would
     * later re-post coordinates the minimizer has already moved on from. Cost
     * is one 3N float64 copy per reported step; see `OptimizeCoordsProgress`.
     *
     * Both kernels (`runLbfgsOptimize`, `runDampedOptimize`) call this one
     * callback with `coords`, including on their early-convergence beat, so
     * this single site covers every reported step of every run.
     */
    const onStep = async (step: {
      step: number;
      energy: number;
      maxForce: number;
      converged: boolean;
      coords: Float64Array;
    }) => {
      emitStep({
        step: step.step,
        maxSteps: job.maxSteps,
        energy: step.energy,
        maxForce: step.maxForce,
        converged: step.converged,
      });
      onProgress?.({
        kind: "coords",
        step: step.step,
        maxSteps: job.maxSteps,
        coords: new Float64Array(step.coords),
        atomCount: minimizeAtomCount,
      });
    };

    let outcome: OptimizeResult;

    if (isMolrsPotential(pair.potential)) {
      outcome = await runLbfgsOptimize(
        {
          frame,
          potential: pair.potential,
          maxSteps: job.maxSteps,
          forceTol: job.forceTol,
          fixed,
          reportEvery: job.reportEvery,
          shouldCancel,
          onStatus: emit,
        },
        onStep,
      );
    } else {
      const xyz0 = copyAtomColumns(frame);
      const b0 = copyBondColumns(frame);
      const softBonds: Array<[number, number]> = [];
      for (let i = 0; i < b0.bondI.length; i++) {
        softBonds.push([b0.bondI[i], b0.bondJ[i]]);
      }
      const box = frame.box;
      try {
        outcome = await runDampedOptimize(
          {
            coords: packCoords(xyz0.x, xyz0.y, xyz0.z),
            box,
            elements: xyz0.elements,
            bonds: softBonds,
            fixed,
            potential: "soft",
            maxSteps: job.maxSteps,
            forceTol: job.forceTol,
            reportEvery: job.reportEvery,
            shouldCancel,
            onStatus: emit,
          },
          onStep,
        );
      } finally {
        safeFree(box);
      }
    }

    const xyz = copyAtomColumns(frame);
    const bonds = copyBondColumns(frame);
    // Relaxed coordinates come from the optimizer outcome — the worker's
    // materialized frame keeps its input coordinates (never written back).
    // Both runners own their result buffer, so this is the one marshal point.
    if (outcome.coords.length !== xyz.n * 3) {
      throw new Error(
        `Optimize returned ${outcome.coords.length / 3} coords for ${xyz.n} atoms`,
      );
    }
    const outX = new Float64Array(xyz.n);
    const outY = new Float64Array(xyz.n);
    const outZ = new Float64Array(xyz.n);
    unpackCoords(outcome.coords, outX, outY, outZ);
    // Always return topology so main never depends on detached pre-transfer state.
    const result: OptimizeJobResult = {
      x: outX,
      y: outY,
      z: outZ,
      elements: xyz.elements,
      bondI: bonds.bondI,
      bondJ: bonds.bondJ,
      bondType: bonds.bondType,
      steps: outcome.steps,
      energy: outcome.energy,
      maxForce: outcome.maxForce,
      converged: outcome.converged,
      cancelled: outcome.cancelled,
      atomCount: xyz.n,
      hydrogensAdded,
      potential: job.potential,
      optimizer: job.optimizer,
    };
    return result;
  } catch (err) {
    throw new Error(formatOptimizeError(err));
  } finally {
    safeFree(frame);
  }
}
