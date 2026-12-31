import { type Box, type Frame, NDArray } from "@molcrafts/molvis-core/molrs";
import {
  readRibbonChainIds,
  writeResidueRows,
} from "../artist/ribbon/backbone_block";
import type { Residue } from "../artist/ribbon/pdb_backbone";
import {
  DEFAULT_RIBBON_STYLE,
  displayRgbFromHex,
  displayRgbToHex,
  type RibbonColorMode,
  type RibbonStyle,
} from "../artist/ribbon/ribbon_style";
import { assignSecondaryStructureAuto } from "../artist/ribbon/secondary_structure";
import { shouldDrawBox } from "../io/box_presence";
import { BaseModifier, ModifierCapability } from "./modifier";
import type { PipelineContext } from "./types";

const BACKBONE_NAMES = new Set(["N", "CA", "C", "O"]);

function parseDisplayColor(
  value: string | readonly [number, number, number],
): [number, number, number] {
  if (typeof value === "string") return displayRgbFromHex(value);
  return [
    Math.max(0, Math.min(1, value[0])),
    Math.max(0, Math.min(1, value[1])),
    Math.max(0, Math.min(1, value[2])),
  ];
}

/**
 * Squared tolerance for "raw displacement equals minimum-image
 * displacement" — allowing for floating-point round-trip noise in the
 * WASM matrix multiply that produces minimum-image vectors. A genuine
 * PBC jump moves the displacement by at least one full cell vector
 * (tens of Å on every realistic system), so this threshold is many
 * orders of magnitude away from any false-positive.
 */
const MI_AGREEMENT_TOL_SQ = 1e-6;

/**
 * Squared CA–CA distance (Å²) above which we treat consecutive
 * residues of the same chain as a chain break — a genuine peptide
 * bond constrains CA[i+1] − CA[i] to ≈ 3.8 Å. 4.5 Å is the
 * conservative cutoff used by PyMOL/ChimeraX for cartoon segment
 * splitting; anything looser would still draw a "ghost bridge"
 * across missing-residue regions, which is the origin of the
 * twisted-leaf artefacts at disordered loops.
 */
const CA_CA_BREAK_DIST_SQ = 4.5 * 4.5;

/**
 * After sorting `rows` by `(chainId, resSeq)`, scan consecutive Cα
 * pairs and rename `chain_id` whenever a pair spans either:
 *   1. A periodic boundary — detected threshold-free by comparing
 *      `r[i] − r[i−1]` to `Box.delta(..., true)`. The two agree iff
 *      the pair lies inside a single image; any disagreement means
 *      the pair crosses at least one full cell vector.
 *   2. A real chain break — raw CA–CA distance > {@link CA_CA_BREAK_DIST_SQ}.
 *      Catches missing residues (`resSeq` jumps from 50 → 60 with the
 *      structure rebuilt across a gap), disordered termini, and
 *      multi-residue loop deletions. Without this, `RibbonRenderer`
 *      would happily fit a smooth spline across a 20 Å gap and
 *      produce the warped triangle strips users see as "twisted leaves".
 *
 * Each split increments a `__brk{n}` suffix on subsequent residues
 * so `readBackboneBlock` groups them as a separate chain and the
 * RibbonRenderer draws independent splines.
 *
 * **Coordinate wrap contract:** this never wraps the whole frame into
 * the cell. Atom positions already went through the system wrap gate
 * ({@link import("../coords").applyWrapIfEnabled}, compose → wrap? →
 * modifiers). MI here is *draw-time chain continuity* only: under wrap
 * a continuous peptide that still spans the cell after fold is split so
 * the ribbon does not bridge images; under as-deposited an ASU that
 * crosses the cell likewise splits.
 */
function splitChainsAtBreaks(
  rows: Residue[],
  box: Box | undefined,
  sourceChains: readonly string[] = [],
): void {
  if (rows.length < 2) return;

  const pairCount = rows.length - 1;
  const aBuf = new Float64Array(pairCount * 3);
  const bBuf = new Float64Array(pairCount * 3);
  for (let i = 1; i < rows.length; i++) {
    const k = (i - 1) * 3;
    // biome-ignore lint/style/noNonNullAssertion: rows pre-filtered to have ca
    const pca = rows[i - 1].ca!;
    // biome-ignore lint/style/noNonNullAssertion: same
    const cca = rows[i].ca!;
    aBuf[k] = pca.x;
    aBuf[k + 1] = pca.y;
    aBuf[k + 2] = pca.z;
    bBuf[k] = cca.x;
    bBuf[k + 1] = cca.y;
    bBuf[k + 2] = cca.z;
  }

  // Minimum-image only with a *usable* box. EM placeholder cells
  // (1×1×1 Å) make every peptide bond look like a PBC jump and
  // fragment the ribbon into single-residue chains → no geometry.
  let miBuf: Float64Array | null = null;
  if (shouldDrawBox(box)) {
    const a = NDArray.from(aBuf, new Uint32Array([pairCount, 3]));
    const b = NDArray.from(bBuf, new Uint32Array([pairCount, 3]));
    try {
      const mi = box.delta(a, b, true);
      try {
        miBuf = mi.toCopy() as Float64Array;
      } finally {
        mi.free();
      }
    } finally {
      a.free();
      b.free();
    }
  }

  let reserved: Set<string> | undefined;
  let prevOrigChain: string | null = null;
  let breaksInChain = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const origChain = r.chainId;
    if (i === 0 || origChain !== prevOrigChain) {
      breaksInChain = 0;
    } else {
      const k = (i - 1) * 3;
      const rawDx = bBuf[k] - aBuf[k];
      const rawDy = bBuf[k + 1] - aBuf[k + 1];
      const rawDz = bBuf[k + 2] - aBuf[k + 2];
      const rawDistSq = rawDx * rawDx + rawDy * rawDy + rawDz * rawDz;

      let isBreak = false;

      // Real chain break by CA–CA distance.
      if (rawDistSq > CA_CA_BREAK_DIST_SQ) {
        isBreak = true;
      }

      // PBC wrap: raw vs minimum-image displacements diverge.
      if (!isBreak && miBuf) {
        const ddx = rawDx - miBuf[k];
        const ddy = rawDy - miBuf[k + 1];
        const ddz = rawDz - miBuf[k + 2];
        if (ddx * ddx + ddy * ddy + ddz * ddz > MI_AGREEMENT_TOL_SQ) {
          isBreak = true;
        }
      }

      if (isBreak) {
        // A generated segment must never share a label with a source chain.
        reserved ??= new Set(sourceChains);
        do {
          breaksInChain++;
        } while (reserved.has(`${origChain}__brk${breaksInChain}`));
      }
    }
    if (breaksInChain > 0) {
      r.chainId = `${origChain}__brk${breaksInChain}`;
    }
    prevOrigChain = origChain;
  }
}

/**
 * Single modifier covering both backbone derivation and ribbon
 * rendering for protein frames.
 *
 * Auto-attaches when the atoms block carries the four PDB-parity
 * residue columns (`name`, `res_name`, `res_id`, `chain`) AND
 * at least one CA atom — the same predicate that distinguishes a
 * polymer from a small-molecule frame.
 *
 * On `apply` the modifier:
 * 1. Walks the atoms block, groups N/CA/C/O atoms by
 *    `(chain, res_id)` into a residues table.
 * 2. Runs a geometric DSSP-lite pass to assign helix/sheet/coil.
 * 3. Writes a `residues` block onto the frame.
 * 4. Tells the artist to (re)build the ribbon mesh from it.
 *
 * This was originally split across `BackboneRibbonModifier`
 * (TransformsData) and a separate render call — but the two were
 * always attached together and never independently useful, so they
 * collapsed back into one modifier with capabilities
 * `{TransformsData, Draws}`.
 */
export class DrawRibbonModifier extends BaseModifier {
  /** Cartoon / backbone ribbon; auto-attach only (not "Draw …"). */
  static readonly NAME = "Cartoon";

  private _colorMode: RibbonColorMode = DEFAULT_RIBBON_STYLE.colorMode;
  private _uniformColor: [number, number, number] = [
    ...DEFAULT_RIBBON_STYLE.uniformColor,
  ];
  private _helixColor: [number, number, number] = [
    ...DEFAULT_RIBBON_STYLE.helixColor,
  ];
  private _sheetColor: [number, number, number] = [
    ...DEFAULT_RIBBON_STYLE.sheetColor,
  ];
  private _coilColor: [number, number, number] = [
    ...DEFAULT_RIBBON_STYLE.coilColor,
  ];
  private _widthScale: number = DEFAULT_RIBBON_STYLE.widthScale;
  private _smoothness: number = DEFAULT_RIBBON_STYLE.smoothness;
  private _opacity: number = DEFAULT_RIBBON_STYLE.opacity;

  constructor(id = "draw-ribbon") {
    super(
      id,
      DrawRibbonModifier.NAME,
      new Set([ModifierCapability.TransformsData, ModifierCapability.Draws]),
    );
  }

  get colorMode(): RibbonColorMode {
    return this._colorMode;
  }
  set colorMode(value: RibbonColorMode) {
    this._colorMode = value;
  }
  get uniformColor(): readonly [number, number, number] {
    return this._uniformColor;
  }
  setUniformColor(rgb: readonly [number, number, number]): void {
    this._uniformColor = [rgb[0], rgb[1], rgb[2]];
  }

  get helixColor(): readonly [number, number, number] {
    return this._helixColor;
  }
  get sheetColor(): readonly [number, number, number] {
    return this._sheetColor;
  }
  get coilColor(): readonly [number, number, number] {
    return this._coilColor;
  }

  /**
   * @description Set helix colour as `#RRGGBB` or display sRGB triple.
   */
  setHelixColor(value: string | readonly [number, number, number]): void {
    this._helixColor = parseDisplayColor(value);
  }
  setSheetColor(value: string | readonly [number, number, number]): void {
    this._sheetColor = parseDisplayColor(value);
  }
  setCoilColor(value: string | readonly [number, number, number]): void {
    this._coilColor = parseDisplayColor(value);
  }
  get widthScale(): number {
    return this._widthScale;
  }
  set widthScale(value: number) {
    this._widthScale = Math.max(0.1, Math.min(5, value));
  }
  get smoothness(): number {
    return this._smoothness;
  }
  set smoothness(value: number) {
    this._smoothness = Math.max(2, Math.min(24, Math.round(value)));
  }
  get opacity(): number {
    return this._opacity;
  }
  set opacity(value: number) {
    this._opacity = Math.max(0, Math.min(1, value));
  }

  getCacheKey(): string {
    return [
      super.getCacheKey(),
      `cm=${this._colorMode}`,
      `uc=${this._uniformColor.join(",")}`,
      `w=${this._widthScale}`,
      `s=${this._smoothness}`,
      `o=${this._opacity}`,
      `hx=${displayRgbToHex(this._helixColor)}`,
      `sx=${displayRgbToHex(this._sheetColor)}`,
      `cx=${displayRgbToHex(this._coilColor)}`,
    ].join(":");
  }

  private currentStyle(): RibbonStyle {
    return {
      colorMode: this._colorMode,
      uniformColor: this._uniformColor,
      helixColor: this._helixColor,
      sheetColor: this._sheetColor,
      coilColor: this._coilColor,
      widthScale: this._widthScale,
      smoothness: this._smoothness,
      opacity: this._opacity,
    };
  }

  matches(frame: Frame): boolean {
    return DrawRibbonModifier.isProteinFrame(frame);
  }

  static isProteinFrame(frame: Frame): boolean {
    if (!frame.has("atoms")) return false;
    const atoms = frame.get("atoms");
    const hasResColumns =
      atoms.has("name") &&
      atoms.dtype("name") === "string" &&
      atoms.has("res_name") &&
      atoms.dtype("res_name") === "string" &&
      atoms.has("res_id") &&
      atoms.dtype("res_id") === "u64" &&
      atoms.has("chain") &&
      atoms.dtype("chain") === "string";
    if (!hasResColumns) return false;
    const names = atoms.copy("name") as string[];
    for (let i = 0; i < names.length; i++) {
      if (names[i].trim() === "CA") return true;
    }
    return false;
  }

  apply(input: Frame, ctx: PipelineContext): Frame {
    if (!DrawRibbonModifier.isProteinFrame(input)) return input;
    if (!input.has("atoms")) return input;
    const atoms = input.get("atoms");
    const n = atoms.nRows;
    if (n === 0) return input;

    const x = atoms.copy("x") as Float64Array;
    const y = atoms.copy("y") as Float64Array;
    const z = atoms.copy("z") as Float64Array;
    const names = atoms.copy("name") as string[];
    const resNames = atoms.copy("res_name") as string[];
    const resSeqs = Array.from(atoms.copy("res_id") as BigUint64Array, Number);
    const chainIds = readRibbonChainIds(atoms);

    const byChainRes = new Map<string, Residue>();
    for (let i = 0; i < n; i++) {
      const atomName = names[i].trim();
      if (!BACKBONE_NAMES.has(atomName)) continue;

      const chainId = chainIds[i];
      const resSeq = resSeqs[i];
      const key = `${chainId}|${resSeq}`;

      let residue = byChainRes.get(key);
      if (!residue) {
        residue = {
          chainId,
          resSeq,
          resName: resNames[i],
          ca: undefined,
          c: undefined,
          n: undefined,
          o: undefined,
          ss: "coil",
        };
        byChainRes.set(key, residue);
      }

      const atom = {
        x: x[i],
        y: y[i],
        z: z[i],
        atomName,
        resName: residue.resName,
        chainId,
        resSeq,
      };
      if (atomName === "CA") residue.ca = atom;
      else if (atomName === "O") residue.o = atom;
      else if (atomName === "C") residue.c = atom;
      else if (atomName === "N") residue.n = atom;
    }

    const rows: Residue[] = [];
    for (const r of byChainRes.values()) if (r.ca) rows.push(r);
    rows.sort(
      (a, b) => a.chainId.localeCompare(b.chainId) || a.resSeq - b.resSeq,
    );

    splitChainsAtBreaks(rows, input.box, chainIds);
    assignSecondaryStructureAuto(rows);
    writeResidueRows(input, rows);

    ctx.app.artist.drawRibbon(input, this.currentStyle());
    return input;
  }

  applyVisibility(app: import("../app").MolvisApp, visible: boolean): void {
    app.artist.ribbonRenderer.setVisible(visible);
  }
}
