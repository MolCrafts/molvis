import { AtomSpecies, toDomainUint } from "@molcrafts/molvis-core";
import {
  normalizeElement,
  PeriodicTableElements,
} from "@molcrafts/molvis-core/elements";
import {
  Block,
  BondPerception,
  Frame,
  type PerceivedBonds,
} from "@molcrafts/molvis-core/molrs";
import { viewAtomCoords } from "../io/atom_coords";
import { shouldDrawBox } from "../io/box_presence";
import {
  isExactOrigin,
  shouldSkipOriginSentinelsForFrame,
} from "../system/occupancy";
import type { BondPairSpec } from "./bond_pairs";
import { BOND_IMAGE_COLUMNS } from "./periodic_images";

/**
 * How a pair of atoms is judged to be bonded: a fixed `distance`, summed
 * `covalent` radii, or per-element-pair windows (`pairs`, VESTA style).
 */
export type BondCriterion = "distance" | "covalent" | "pairs";

/** Atomic number by element symbol. */
const ATOMIC_NUMBER = new Map(
  PeriodicTableElements.map((e) => [e.symbol, e.atomicNumber]),
);

/** Carbon stands in for an unknown species under the covalent rule. */
const FALLBACK_ATOMIC_NUMBER = 6;

/**
 * Geometry → bond topology, perceived by molrs `BondPerception`. No
 * pipeline, no modifier, no DOM.
 *
 * Construct → set criterion / cutoffs → {@link PerceiveBonds.apply}.
 * The compute worker uses {@link PerceiveBonds.forForceField}; the pipeline
 * modifier is a thin wrapper around the same object.
 *
 * What molvis decides before the search: origin sentinels (atoms molpack
 * parked at exactly (0, 0, 0)) are left out; unwrapped `xu/yu/zu` are
 * searched free-boundary (wrapping them invents bonds), wrapped `x/y/z`
 * carry the drawable cell. In a cell too thin for the minimum image, molrs
 * bonds each pair through every image it reaches, and the bonds block gains
 * {@link BOND_IMAGE_COLUMNS}.
 */
export class PerceiveBonds {
  criterion: BondCriterion = "covalent";
  /** Fixed distance cutoff in Å (`distance` criterion). */
  cutoff = 1.8;
  /** Scale on summed covalent radii (`covalent` criterion). */
  tolerance = 1.2;
  /**
   * Lower distance bound in Å; pairs closer than this are rejected
   * (`distance` / `covalent` — a pair spec carries its own `min`).
   */
  minDistance = 0.4;
  /** Element-pair windows (`pairs` criterion). */
  pairs: readonly BondPairSpec[] = [];

  /** True when `frame` has the species data covalent mode needs. */
  static hasElementData(frame: Frame): boolean {
    if (!frame.has("atoms")) return false;
    const atoms = frame.get("atoms");
    return new AtomSpecies(atoms).has();
  }

  /**
   * Force-field preflight: covalent when species exist, else fixed
   * distance. Returns a new frame (caller owns it).
   */
  static forForceField(input: Frame): Frame {
    const job = new PerceiveBonds();
    job.criterion = PerceiveBonds.hasElementData(input)
      ? "covalent"
      : "distance";
    return job.apply(input);
  }

  /**
   * Rebuild `bonds` from geometry. Returns `input` unchanged when there
   * is nothing to perceive; otherwise a new frame with atoms + bonds.
   */
  apply(input: Frame): Frame {
    const atoms = input.has("atoms") ? input.get("atoms") : undefined;
    if (!atoms || atoms.nRows < 2) return input;
    const view = viewAtomCoords(atoms);
    if (!view) return input;
    // Copied before anything allocates in WASM: growing its memory detaches
    // the views.
    const unwrapped = view.columns.x !== "x";
    const coords = {
      x: Float64Array.from(view.x),
      y: Float64Array.from(view.y),
      z: Float64Array.from(view.z),
    };
    if (this.criterion === "pairs" && this.pairs.length === 0) return input;
    const species =
      this.criterion === "distance" ? undefined : new AtomSpecies(atoms);
    if (species && !species.has()) return input;

    const numbers = species
      ? this.searchNumbers(species.symbols().map(normalizeElement))
      : undefined;
    const dropSentinels = shouldSkipOriginSentinelsForFrame(
      input,
      coords.x,
      coords.y,
      coords.z,
      atoms.nRows,
    );
    const kept: number[] = [];
    for (let i = 0; i < atoms.nRows; i++) {
      if (numbers && numbers[i] === 0) continue;
      if (
        dropSentinels &&
        isExactOrigin(coords.x[i], coords.y[i], coords.z[i])
      ) {
        continue;
      }
      kept.push(i);
    }
    if (kept.length === 0) return PerceiveBonds.withBonds(input, atoms, [], []);

    const x = Float64Array.from(kept, (i) => coords.x[i]);
    const y = Float64Array.from(kept, (i) => coords.y[i]);
    const z = Float64Array.from(kept, (i) => coords.z[i]);
    const search = new Frame();
    const block = new Block();
    block.set("x", x);
    block.set("y", y);
    block.set("z", z);
    if (numbers) {
      block.set("atomic_number", toDomainUint(kept.map((i) => numbers[i])));
    }
    search.set("atoms", block);
    const box = input.box;
    if (!unwrapped && shouldDrawBox(box)) search.box = box;

    const perception = this.perception();
    let bonds: PerceivedBonds | undefined;
    try {
      bonds = perception.perceive(search);
      const images = bonds.images();
      return PerceiveBonds.withBonds(
        input,
        atoms,
        Array.from(bonds.i(), (k) => kept[k]),
        Array.from(bonds.j(), (k) => kept[k]),
        images,
      );
    } finally {
      bonds?.free();
      perception.free();
      search.free();
    }
  }

  /**
   * Each atom's atomic number for the search; `0` marks an atom left out.
   * An unknown species is carbon under the covalent rule (it still bonds by
   * a typical radius) and left out under pair windows (it matches none).
   */
  private searchNumbers(symbols: readonly string[]): number[] {
    const fallback = this.criterion === "covalent" ? FALLBACK_ATOMIC_NUMBER : 0;
    return symbols.map((symbol) => ATOMIC_NUMBER.get(symbol) ?? fallback);
  }

  private perception(): BondPerception {
    let perception: BondPerception;
    switch (this.criterion) {
      case "distance":
        perception = BondPerception.distance(this.cutoff);
        break;
      case "covalent":
        perception = BondPerception.covalent(this.tolerance);
        break;
      case "pairs":
        perception = BondPerception.pairWindows(
          this.pairs.map((p) => p.a1),
          this.pairs.map((p) => p.a2),
          Float64Array.from(this.pairs, (p) => p.min),
          Float64Array.from(this.pairs, (p) => p.max),
        );
        break;
    }
    perception.minDistance = this.minDistance;
    return perception;
  }

  /**
   * `input` with its `bonds` block replaced by the perceived pairs, with
   * {@link BOND_IMAGE_COLUMNS} when `images` (xyz triples) are given. Every
   * other block, the metadata and the box carry over unchanged.
   */
  private static withBonds(
    input: Frame,
    atoms: Block,
    bondI: number[],
    bondJ: number[],
    images?: ArrayLike<number>,
  ): Frame {
    const result = new Frame();
    result.set("atoms", atoms);
    for (const name of input.keys()) {
      if (name === "atoms" || name === "bonds") continue;
      result.set(name, input.get(name));
    }
    for (const key of input.metaKeys()) {
      const value = input.getMeta(key);
      if (value !== undefined) result.setMeta(key, value);
    }

    if (bondI.length > 0) {
      const bonds = new Block();
      bonds.set("atomi", toDomainUint(bondI));
      bonds.set("atomj", toDomainUint(bondJ));
      if (images) {
        BOND_IMAGE_COLUMNS.forEach((name, d) => {
          bonds.set(
            name,
            Int32Array.from(bondI, (_, b) => images[3 * b + d]),
          );
        });
      }
      result.set("bonds", bonds);
    }

    const box = input.box;
    if (box) result.box = box;
    return result;
  }
}
