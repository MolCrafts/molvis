import type { Atom2D } from "../types";
import { DEPICTION_TOKENS } from "./depiction-tokens";

import { colorForElement } from "./element_colors";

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
 * and the formal charge as a ringed sign set as a superscript after the
 * last run.
 *
 * Coordinates are screen pixels, y down. `neighbors` are the screen positions
 * of the bonded atoms; they decide which side the hydrogens and a port
 * marker go on.
 */
export class AtomLabel {
  /** Unit vector pointing away from the bonds (straight up when isolated). */
  readonly freeDirection: Point;
  private readonly hydrogensLeft: boolean;

  constructor(
    private readonly atom: Atom2D,
    origin: Point,
    neighbors: readonly Point[],
  ) {
    let sx = 0;
    let sy = 0;
    for (const p of neighbors) {
      const length = Math.hypot(p.x - origin.x, p.y - origin.y) || 1;
      sx += (p.x - origin.x) / length;
      sy += (p.y - origin.y) / length;
    }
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

  colorForRun(role: LabelRun["role"], textColor: string): string {
    if (this.atom.color) return this.atom.color;
    return role === "element" || role === "hydrogen"
      ? colorForElement(this.atom.element)
      : textColor;
  }

  /** Text runs for a label at `fontPx`. The charge sign is {@link chargeMark}. */
  runs(fontPx: number): LabelRun[] {
    const { runs, right } = this.symbolRuns(fontPx);
    const magnitude = Math.abs(this.atom.charge ?? 0);
    if (magnitude <= 1) return runs;
    const t = DEPICTION_TOKENS;
    return [
      ...runs,
      {
        text: String(magnitude),
        dx: right + fontPx * t.chargeGapEm,
        dy: -fontPx * t.chargeRiseEm,
        size: fontPx * t.chargeMagnitudeEm,
        weight: t.chargeMagnitudeWeight,
        anchor: "start",
        role: "charge",
      },
    ];
  }

  /** Ringed sign of the formal charge at `fontPx`, or null when neutral. */
  chargeMark(fontPx: number): ChargeMark | null {
    const charge = this.atom.charge ?? 0;
    if (!charge) return null;
    const t = DEPICTION_TOKENS;
    const gap = fontPx * t.chargeGapEm;
    const magnitude = Math.abs(charge);
    const digits =
      magnitude > 1
        ? atomLabelWidth(String(magnitude), fontPx * t.chargeMagnitudeEm) + gap
        : 0;
    const radius = fontPx * t.chargeRingEm;
    const cx = this.symbolRuns(fontPx).right + gap + digits + radius;
    const cy = -fontPx * t.chargeRiseEm;
    const arm = fontPx * t.chargeSignArmEm;
    const bar = { from: { x: cx - arm, y: cy }, to: { x: cx + arm, y: cy } };
    return {
      cx,
      cy,
      radius,
      strokes:
        charge > 0
          ? [bar, { from: { x: cx, y: cy - arm }, to: { x: cx, y: cy + arm } }]
          : [bar],
    };
  }

  /** Element and hydrogen runs, and where they end on the right. */
  private symbolRuns(fontPx: number): { runs: LabelRun[]; right: number } {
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
    let right = elementHalf;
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
        right = elementHalf + hWidth;
        if (count > 1) {
          out.push({
            text: String(count),
            dx: right,
            dy: fontPx * 0.3,
            size: subSize,
            weight: DEPICTION_TOKENS.labelWeight,
            anchor: "start",
            role: "hydrogen",
          });
          right += subWidth;
        }
      }
    }
    return { runs: out, right };
  }

  /** Horizontal extent of the element + hydrogen runs, for the knockout behind them. */
  extent(fontPx: number): { left: number; right: number } {
    let left = Infinity;
    let right = -Infinity;
    for (const run of this.runs(fontPx)) {
      if (run.role === "charge") continue;
      const width = atomLabelWidth(run.text, run.size);
      const start = run.anchor === "middle" ? run.dx - width / 2 : run.dx;
      left = Math.min(left, start);
      right = Math.max(right, start + width);
    }
    return { left, right };
  }
}
