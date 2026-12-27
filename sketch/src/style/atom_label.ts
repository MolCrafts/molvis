import type { Atom2D } from "../types";
import { DEPICTION_TOKENS } from "./depiction-tokens";

import type { ElementColors } from "./element_colors";

interface Point {
  x: number;
  y: number;
}

/** One piece of text in an atom label, positioned relative to the atom. */
export interface LabelRun {
  text: string;
  /** Horizontal offset of the run's anchor from the atom, in px. */
  dx: number;
  /** Vertical offset (screen y-down) of the run's middle, in px. */
  dy: number;
  /** Font size in px. */
  size: number;
  weight: number;
  anchor: "start" | "middle";
  /** Element and hydrogen symbols carry the chemical encoding. */
  role: "element" | "hydrogen" | "charge" | "custom";
}

/**
 * Formal-charge mark: a ring with the sign drawn inside it as strokes.
 * Offsets are relative to the atom, in px, screen y down.
 */
export interface ChargeMark {
  cx: number;
  cy: number;
  radius: number;
  /** One bar for a negative charge, a cross for a positive one. */
  strokes: Array<{ from: Point; to: Point }>;
}

/**
 * Approximate advance of bold Helvetica/Arial glyphs, as a fraction of the
 * font size. Labels are laid out without a text-measuring context (the SVG
 * export also runs in Node), so widths come from these classes.
 */
const ADVANCE = { upper: 0.74, lower: 0.42, digit: 0.56 } as const;

/** Approximate rendered width of `text` at `size` px. */
export function atomLabelWidth(text: string, size: number): number {
  let em = 0;
  for (const ch of text) {
    if (ch >= "0" && ch <= "9") em += ADVANCE.digit;
    else if (ch === ch.toLowerCase() && ch !== ch.toUpperCase())
      em += ADVANCE.lower;
    else em += ADVANCE.upper;
  }
  return em * size;
}

/**
 * Text layout of one atom's label, shared by the canvas renderer and the SVG
 * exporter so both draw the same thing: the element symbol centred on the
 * atom, implicit hydrogens (`OH`, `H₂N`) on the side away from the bonds,
 * and the formal charge as a ringed sign beside the label: a superscript
 * after the last run, unless a bond is there.
 *
 * Coordinates are screen pixels, y down. `neighbors` are the screen positions
 * of the bonded atoms; they decide which side the hydrogens and a port
 * marker go on.
 */
export class AtomLabel {
  /** Unit vector pointing away from the bonds (straight up when isolated). */
  readonly freeDirection: Point;
  private readonly hydrogensLeft: boolean;
  /** Unit vectors along the bonds. */
  private readonly bonds: readonly Point[];

  constructor(
    private readonly atom: Atom2D,
    origin: Point,
    neighbors: readonly Point[],
  ) {
    this.bonds = neighbors.map((p) => {
      const length = Math.hypot(p.x - origin.x, p.y - origin.y) || 1;
      return { x: (p.x - origin.x) / length, y: (p.y - origin.y) / length };
    });
    const sx = this.bonds.reduce((sum, bond) => sum + bond.x, 0);
    const sy = this.bonds.reduce((sum, bond) => sum + bond.y, 0);
    const length = Math.hypot(sx, sy);
    this.freeDirection =
      length < 1e-6 ? { x: 0, y: -1 } : { x: -sx / length, y: -sy / length };
    // Bonds mostly to the right → hydrogens read right-to-left (`HO–`).
    this.hydrogensLeft = neighbors.length > 0 && sx > 0.25;
  }

  /** Whether the label carries implicit hydrogens. */
  get hasHydrogens(): boolean {
    return (this.atom.hydrogens ?? 0) > 0;
  }

  colorForRun(
    role: LabelRun["role"],
    theme: { labelFill: string; elementColors: ElementColors },
  ): string {
    if (this.atom.color) return this.atom.color;
    const encoded = role === "element" || role === "hydrogen";
    return (
      (encoded && theme.elementColors[this.atom.element]) || theme.labelFill
    );
  }

  /** Text runs for a label at `fontPx`. The charge sign is {@link chargeMark}. */
  runs(fontPx: number): LabelRun[] {
    const runs = this.symbolRuns(fontPx);
    const magnitude = Math.abs(this.atom.charge ?? 0);
    if (magnitude <= 1) return runs;
    const { left, cy } = this.chargePlace(fontPx);
    return [
      ...runs,
      {
        text: String(magnitude),
        dx: left,
        dy: cy,
        size: fontPx * DEPICTION_TOKENS.chargeMagnitudeEm,
        weight: DEPICTION_TOKENS.chargeMagnitudeWeight,
        anchor: "start",
        role: "charge",
      },
    ];
  }

  /** Ringed sign of the formal charge at `fontPx`, or null when neutral. */
  chargeMark(fontPx: number): ChargeMark | null {
    const charge = this.atom.charge ?? 0;
    if (!charge) return null;
    const { cx, cy } = this.chargePlace(fontPx);
    const arm = fontPx * DEPICTION_TOKENS.chargeSignArmEm;
    const bar = { from: { x: cx - arm, y: cy }, to: { x: cx + arm, y: cy } };
    return {
      cx,
      cy,
      radius: fontPx * DEPICTION_TOKENS.chargeRingEm,
      strokes:
        charge > 0
          ? [bar, { from: { x: cx, y: cy - arm }, to: { x: cx, y: cy + arm } }]
          : [bar],
    };
  }

  /**
   * Where the charge goes: the ring's centre and the left end of its
   * magnitude. The first place no bond runs through: the label's upper
   * corners — a magnitude at a lower one reads as a subscript — then its
   * lower corners, then above and below it. The place farthest from the
   * bonds when all are taken.
   */
  private chargePlace(fontPx: number): {
    left: number;
    cx: number;
    cy: number;
  } {
    const t = DEPICTION_TOKENS;
    const gap = fontPx * t.chargeGapEm;
    const rise = fontPx * t.chargeRiseEm;
    const radius = fontPx * t.chargeRingEm;
    const magnitude = Math.abs(this.atom.charge ?? 0);
    const digits =
      magnitude > 1
        ? atomLabelWidth(String(magnitude), fontPx * t.chargeMagnitudeEm)
        : 0;
    const width = (digits && digits + gap) + 2 * radius;
    const symbol = runsExtent(this.symbolRuns(fontPx));
    const after = symbol.right + gap;
    const before = symbol.left - gap - width;
    const clear = fontPx * t.labelCapEm + gap + radius;
    const places = [
      [after, -rise],
      [before, -rise],
      [after, rise],
      [before, rise],
      [-width / 2, -clear],
      [-width / 2, clear],
    ].map(([left, cy]) => {
      const cx = left + width - radius;
      const parts = [{ x: cx, y: cy, reach: radius }];
      if (digits)
        parts.push({ x: left + digits / 2, y: cy, reach: digits / 2 });
      const room = Math.min(
        ...parts.flatMap((part) =>
          this.bonds.map((bond) => distanceToRay(part, bond) - part.reach),
        ),
      );
      return { left, cx, cy, room };
    });
    return (
      places.find(({ room }) => room >= gap) ??
      places.reduce((best, place) => (place.room > best.room ? place : best))
    );
  }

  /** Element and hydrogen runs. */
  private symbolRuns(fontPx: number): LabelRun[] {
    const text = this.atom.label ?? this.atom.element;
    const elementHalf = atomLabelWidth(text, fontPx) / 2;
    const out: LabelRun[] = [
      {
        text,
        dx: 0,
        dy: 0,
        size: fontPx,
        weight: DEPICTION_TOKENS.labelWeight,
        anchor: "middle",
        role: this.atom.label ? "custom" : "element",
      },
    ];
    const count = this.atom.hydrogens ?? 0;
    if (count > 0) {
      const hWidth = atomLabelWidth("H", fontPx);
      const subSize = fontPx * 0.68;
      const subWidth = count > 1 ? atomLabelWidth(String(count), subSize) : 0;
      if (this.hydrogensLeft) {
        const hCenter = -elementHalf - subWidth - hWidth / 2;
        out.push({
          text: "H",
          dx: hCenter,
          dy: 0,
          size: fontPx,
          weight: DEPICTION_TOKENS.labelWeight,
          anchor: "middle",
          role: "hydrogen",
        });
        if (count > 1) {
          out.push({
            text: String(count),
            dx: hCenter + hWidth / 2,
            dy: fontPx * 0.3,
            size: subSize,
            weight: DEPICTION_TOKENS.labelWeight,
            anchor: "start",
            role: "hydrogen",
          });
        }
      } else {
        const hCenter = elementHalf + hWidth / 2;
        out.push({
          text: "H",
          dx: hCenter,
          dy: 0,
          size: fontPx,
          weight: DEPICTION_TOKENS.labelWeight,
          anchor: "middle",
          role: "hydrogen",
        });
        if (count > 1) {
          out.push({
            text: String(count),
            dx: elementHalf + hWidth,
            dy: fontPx * 0.3,
            size: subSize,
            weight: DEPICTION_TOKENS.labelWeight,
            anchor: "start",
            role: "hydrogen",
          });
        }
      }
    }
    return out;
  }

  /** Horizontal extent of the element + hydrogen runs, for the knockout behind them. */
  extent(fontPx: number): { left: number; right: number } {
    return runsExtent(this.symbolRuns(fontPx));
  }
}

/** Horizontal extent of `runs`. */
function runsExtent(runs: readonly LabelRun[]): {
  left: number;
  right: number;
} {
  const spans = runs.map((run) => {
    const width = atomLabelWidth(run.text, run.size);
    const start = run.anchor === "middle" ? run.dx - width / 2 : run.dx;
    return [start, start + width];
  });
  return {
    left: Math.min(...spans.map(([start]) => start)),
    right: Math.max(...spans.map(([, end]) => end)),
  };
}

/** Distance of `point` from the ray leaving the origin along `direction`. */
function distanceToRay(point: Point, direction: Point): number {
  const along = Math.max(0, point.x * direction.x + point.y * direction.y);
  return Math.hypot(
    point.x - along * direction.x,
    point.y - along * direction.y,
  );
}
