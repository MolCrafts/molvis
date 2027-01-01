/**
 * The measurements on the canvas: distances, angles and dihedrals between
 * atoms of the primary object, named by atom id. Values are measured from
 * the atoms' drawn positions and follow them as frames change; the saved
 * form records only the atoms and the display format.
 */

import type { Vector3 } from "@babylonjs/core";
import type { Box } from "@molcrafts/molvis-core/molrs";
import {
  measureAngle,
  measureDihedral,
  measureDisplacement,
} from "../coords/measure";
import type { EventEmitter, MolvisEventMap } from "../events";

export type MeasurementKind = "distance" | "angle" | "dihedral";

const ARITY: Readonly<Record<MeasurementKind, number>> = {
  distance: 2,
  angle: 3,
  dihedral: 4,
};

export const DISTANCE_UNITS = ["angstrom", "nanometer", "picometer"] as const;
export const ANGLE_UNITS = ["degrees", "radians"] as const;
const MAX_PRECISION = 6;

export interface MeasureFormat {
  readonly distanceUnit: (typeof DISTANCE_UNITS)[number];
  readonly angleUnit: (typeof ANGLE_UNITS)[number];
  /** Digits after the decimal point, 1–6. */
  readonly precision: number;
}

export const DEFAULT_MEASURE_FORMAT: MeasureFormat = {
  distanceUnit: "angstrom",
  angleUnit: "degrees",
  precision: 2,
};

export interface SavedMeasurement {
  kind: MeasurementKind;
  atoms: number[];
}

/** What a project stores: the atoms of each measurement and the format. */
export interface SavedMeasurements {
  format: MeasureFormat;
  items: SavedMeasurement[];
}

/** One measurement as last measured. */
export interface Reading {
  readonly id: string;
  readonly kind: MeasurementKind;
  readonly atoms: readonly number[];
  /** Å for a distance, radians for an angle; null when an atom is gone. */
  readonly value: number | null;
  /** A distance's drawn segment: from its first atom to the image measured. */
  readonly segment: { readonly from: Vector3; readonly to: Vector3 } | null;
}

/** Where atom `atomId` is drawn, or null when it is not on the canvas. */
export type AtomLocator = (atomId: number) => Vector3 | null;

/** The drawn rows' atom identities (see `pipeline/atom_identity.ts`). */
export type AtomIdentities = () => readonly number[];

/**
 * One measured atom. A frame may list the same atoms in another order, so
 * the atom is followed by its identity, not by its row.
 */
export interface AtomAnchor {
  readonly atom: number;
  readonly identity: number;
}

const UNIT_SYMBOL = { angstrom: "Å", nanometer: "nm", picometer: "pm" };
const PER_ANGSTROM = { angstrom: 1, nanometer: 0.1, picometer: 100 };

export class Measurements {
  private _items: readonly Reading[] = [];
  private _format: MeasureFormat = DEFAULT_MEASURE_FORMAT;
  private _nextId = 1;
  private readonly anchors = new Map<string, readonly AtomAnchor[]>();

  constructor(
    private readonly events: EventEmitter<MolvisEventMap>,
    private readonly locate: AtomLocator,
    private readonly identities: AtomIdentities = () => [],
  ) {}

  /** Remember `atom` so {@link resolve} finds it again after a reorder. */
  anchor(atom: number, identities = this.identities()): AtomAnchor {
    return { atom, identity: identities[atom] ?? atom };
  }

  /** The atom `anchor` names now, or null when it is gone. */
  resolve(
    { atom, identity }: AtomAnchor,
    identities = this.identities(),
  ): number | null {
    const row =
      (identities[atom] ?? atom) === identity
        ? atom
        : identities.indexOf(identity);
    return row >= 0 && this.locate(row) ? row : null;
  }

  get items(): readonly Reading[] {
    return this._items;
  }

  get format(): MeasureFormat {
    return this._format;
  }

  /** Measure `atoms` (2, 3 or 4 by `kind`); `box` gives minimum images. */
  add(
    kind: MeasurementKind,
    atoms: readonly number[],
    box: Box | undefined,
  ): Reading {
    const checked = checkItem({ kind, atoms }, "measurement");
    const reading = this.measure(
      `measure-${this._nextId++}`,
      checked.kind,
      checked.atoms,
      box,
    );
    this._items = [...this._items, reading];
    this.changed();
    return reading;
  }

  /** Measure every item again, after the atoms moved. */
  refresh(box: Box | undefined): void {
    if (this._items.length === 0) return;
    const identities = this.identities();
    const next = this._items.map((r) => {
      const atoms =
        this.anchors.get(r.id)?.map((a) => this.resolve(a, identities)) ?? [];
      // A reading whose atom is gone keeps naming it, and shows no value.
      return atoms.every((atom) => atom !== null)
        ? this.measure(r.id, r.kind, atoms, box)
        : { ...r, value: null, segment: null };
    });
    if (next.every((r, i) => sameReading(r, this._items[i]))) return;
    this._items = next;
    this.changed();
  }

  setFormat(patch: Partial<MeasureFormat>): void {
    this._format = checkFormat({ ...this._format, ...patch }, "format");
    this.changed();
  }

  clear(): void {
    if (this._items.length === 0) return;
    this._items = [];
    this.anchors.clear();
    this.changed();
  }

  /** `reading`'s value in the current format; "—" when it has none. */
  display(reading: Reading): string {
    const { value } = reading;
    if (value === null) return "—";
    const { distanceUnit, angleUnit, precision } = this._format;
    if (reading.kind === "distance") {
      const scaled = value * PER_ANGSTROM[distanceUnit];
      return `${scaled.toFixed(precision)} ${UNIT_SYMBOL[distanceUnit]}`;
    }
    return angleUnit === "degrees"
      ? `${((value * 180) / Math.PI).toFixed(precision)}°`
      : `${value.toFixed(precision)} rad`;
  }

  /** Display rows, distances first, then angles, then dihedrals. */
  readings(): {
    id: string;
    type: MeasurementKind;
    atoms: readonly number[];
    value: string;
  }[] {
    return [...this._items]
      .sort((a, b) => ARITY[a.kind] - ARITY[b.kind])
      .map((r) => ({
        id: r.id,
        type: r.kind,
        atoms: r.atoms,
        value: this.display(r),
      }));
  }

  toSaved(): SavedMeasurements {
    return {
      format: { ...this._format },
      items: this._items.map(({ kind, atoms }) => ({
        kind,
        atoms: [...atoms],
      })),
    };
  }

  /** Replace every measurement with `saved`, checked by {@link check}. */
  restore(saved: SavedMeasurements, box: Box | undefined): void {
    this._format = saved.format;
    this.anchors.clear();
    this._items = saved.items.map(({ kind, atoms }) =>
      this.measure(`measure-${this._nextId++}`, kind, atoms, box),
    );
    this.changed();
  }

  /** `raw` as a saved form; throws naming the first thing wrong. */
  static check(raw: unknown, where: string): SavedMeasurements {
    if (!isRecord(raw)) throw new Error(`${where} must be an object`);
    if (!Array.isArray(raw.items)) {
      throw new Error(`${where}.items must be an array`);
    }
    return {
      format: checkFormat(raw.format, `${where}.format`),
      items: raw.items.map((item, i) =>
        checkItem(item, `${where}.items[${i}]`),
      ),
    };
  }

  private measure(
    id: string,
    kind: MeasurementKind,
    atoms: readonly number[],
    box: Box | undefined,
  ): Reading {
    if (!this.anchors.has(id)) {
      const identities = this.identities();
      this.anchors.set(
        id,
        atoms.map((atom) => this.anchor(atom, identities)),
      );
    }
    const points = atoms.map(this.locate);
    const located = points.every((p) => p !== null)
      ? (points as Vector3[])
      : null;
    if (!located) return { id, kind, atoms, value: null, segment: null };
    if (kind === "distance") {
      const [from, to] = located;
      const delta = measureDisplacement(box, from, to);
      return {
        id,
        kind,
        atoms,
        value: delta.length(),
        segment: { from: from.clone(), to: from.add(delta) },
      };
    }
    const value =
      kind === "angle"
        ? measureAngle(box, located[0], located[1], located[2])
        : measureDihedral(box, located[0], located[1], located[2], located[3]);
    return { id, kind, atoms, value, segment: null };
  }

  private changed(): void {
    this.events.emit("measurements-change", undefined);
  }
}

/** Whether `a` reads and draws like `b`: nothing to redraw. */
function sameReading(a: Reading, b: Reading): boolean {
  return (
    Object.is(a.value, b.value) &&
    a.atoms.every((atom, i) => atom === b.atoms[i]) &&
    (a.segment === b.segment ||
      (!!a.segment &&
        !!b.segment &&
        a.segment.from.equals(b.segment.from) &&
        a.segment.to.equals(b.segment.to)))
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function checkItem(raw: unknown, where: string): SavedMeasurement {
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  const { kind, atoms } = raw;
  if (typeof kind !== "string" || !Object.hasOwn(ARITY, kind)) {
    throw new Error(
      `${where}.kind must be one of ${Object.keys(ARITY).join(", ")}`,
    );
  }
  const arity = ARITY[kind as MeasurementKind];
  if (!Array.isArray(atoms) || atoms.length !== arity) {
    throw new Error(`${where}.atoms must list ${arity} atoms for a ${kind}`);
  }
  for (const atom of atoms) {
    if (!Number.isInteger(atom) || (atom as number) < 0) {
      throw new Error(`${where}.atoms must hold non-negative integer atom ids`);
    }
  }
  return { kind: kind as MeasurementKind, atoms: [...(atoms as number[])] };
}

function checkFormat(raw: unknown, where: string): MeasureFormat {
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  const { distanceUnit, angleUnit, precision } = raw;
  if (!DISTANCE_UNITS.includes(distanceUnit as MeasureFormat["distanceUnit"])) {
    throw new Error(
      `${where}.distanceUnit must be one of ${DISTANCE_UNITS.join(", ")}`,
    );
  }
  if (!ANGLE_UNITS.includes(angleUnit as MeasureFormat["angleUnit"])) {
    throw new Error(
      `${where}.angleUnit must be one of ${ANGLE_UNITS.join(", ")}`,
    );
  }
  if (
    !Number.isInteger(precision) ||
    (precision as number) < 1 ||
    (precision as number) > MAX_PRECISION
  ) {
    throw new Error(
      `${where}.precision must be an integer from 1 to ${MAX_PRECISION}`,
    );
  }
  return {
    distanceUnit: distanceUnit as MeasureFormat["distanceUnit"],
    angleUnit: angleUnit as MeasureFormat["angleUnit"],
    precision: precision as number,
  };
}
