import {
  type Box,
  type Frame,
  Hierarchy,
  NDArray,
} from "@molcrafts/molvis-core/molrs";
import type { Residue } from "../artist/ribbon/backbone";
import {
  readRibbonChainIds,
  writeResidueRows,
} from "../artist/ribbon/backbone_block";
import {
  type Nucleotide,
  nucleicStrands,
  nucleotideOf,
} from "../artist/ribbon/nucleic";
import {
  DEFAULT_RIBBON_STYLE,
  displayRgbFromHex,
  type RibbonColorMode,
  type RibbonStyle,
} from "../artist/ribbon/ribbon_style";
import { assignSecondaryStructureAuto } from "../artist/ribbon/secondary_structure";
import { shouldDrawBox } from "../io/box_presence";
import type { MolecularObject } from "../scene/molecular_object";
import { BaseModifier, ModifierCapability } from "./modifier";
import type { ModifierSchema, ParamValues } from "./param_schema";
import type { PipelineContext } from "./types";

const BACKBONE_NAMES = new Set(["N", "CA", "C", "O"]);
/** The atoms a polymer is known by: a protein's Cα, a nucleotide's `C1'`
 * (`C1*` before PDB v3). */
const POLYMER_NAMES = new Set(["CA", "C1'", "C1*"]);

const RIBBON_COLOR_MODES: readonly RibbonColorMode[] = [
  "ss",
  "spectrum",
  "chain",
  "uniform",
];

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

  // A literal mmCIF chain may already be named e.g. "A__brk1".
  let sourceIds: Set<string> | undefined;
  let prevOrigChain: string | null = null;
  let pieceId = "";
  let pieceNumber = 0;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const origChain = r.chainId;
    if (i === 0 || origChain !== prevOrigChain) {
      pieceNumber = 0;
      pieceId = origChain;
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
        sourceIds ??= new Set(sourceChains);
        do {
          pieceNumber++;
          pieceId = `${origChain}__brk${pieceNumber}`;
        } while (sourceIds.has(pieceId));
      }
    }
    r.chainId = pieceId;
    prevOrigChain = origChain;
  }
}

/**
 * Single modifier covering both backbone derivation and cartoon
 * rendering for protein and nucleic-acid frames.
 *
 * Auto-attaches when the atoms block carries the four PDB-parity
 * residue columns (`name`, `res_name`, `res_id`, `chain`) AND
 * at least one CA or C1' atom — the same predicate that distinguishes
 * a polymer from a small-molecule frame.
 *
 * On `apply` the modifier:
 * 1. Walks the atoms block, groups N/CA/C/O atoms by
 *    `(chain, res_id)` into a residues table, and collects the
 *    nucleotides into strands.
 * 2. Assigns helix/sheet/coil: what the file states, else DSSP.
 * 3. Writes a `residues` block onto the frame.
 * 4. Tells the artist to (re)build the cartoon from both.
 *
 * This was originally split across `BackboneRibbonModifier`
 * (TransformsData) and a separate render call — but the two were
 * always attached together and never independently useful, so they
 * collapsed back into one modifier with capabilities
 * `{TransformsData, Draws}`.
 */
export class DrawRibbonModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "cartoon";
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

  readonly schema: ModifierSchema = {
    params: {
      colorMode: {
        kind: "enum",
        label: "Color by",
        description:
          "ss: secondary structure; spectrum: N to C; chain; uniform: one color",
        options: RIBBON_COLOR_MODES,
        default: DEFAULT_RIBBON_STYLE.colorMode,
      },
      uniformColor: {
        kind: "vector3",
        label: "Uniform color",
        description: "Display RGB in [0, 1] of the uniform mode",
        default: DEFAULT_RIBBON_STYLE.uniformColor,
      },
      helixColor: {
        kind: "vector3",
        label: "Helix color",
        description: "Display RGB in [0, 1] of helices",
        default: DEFAULT_RIBBON_STYLE.helixColor,
      },
      sheetColor: {
        kind: "vector3",
        label: "Sheet color",
        description: "Display RGB in [0, 1] of sheets",
        default: DEFAULT_RIBBON_STYLE.sheetColor,
      },
      coilColor: {
        kind: "vector3",
        label: "Coil color",
        description: "Display RGB in [0, 1] of coils",
        default: DEFAULT_RIBBON_STYLE.coilColor,
      },
      widthScale: {
        kind: "number",
        label: "Width",
        description: "Multiplier on each profile's nominal width",
        default: DEFAULT_RIBBON_STYLE.widthScale,
        min: 0.1,
        max: 5,
        unit: "×",
      },
      smoothness: {
        kind: "number",
        label: "Smoothness",
        description: "Spline subdivisions per residue",
        default: DEFAULT_RIBBON_STYLE.smoothness,
        min: 2,
        max: 24,
        integer: true,
      },
      opacity: {
        kind: "number",
        label: "Opacity",
        default: DEFAULT_RIBBON_STYLE.opacity,
        min: 0,
        max: 1,
      },
    },
    io: {
      reads: [
        "atoms.x",
        "atoms.y",
        "atoms.z",
        "atoms.name",
        "atoms.res_name",
        "atoms.res_id",
        "atoms.chain",
        "atoms.secondary_structure",
      ],
      writes: ["residues"],
      produces: ["drawing"],
    },
  };

  /** Through the setters: the secondary-structure ones clamp to [0, 1]. */
  protected override assignParams(values: ParamValues): void {
    type Rgb = readonly [number, number, number];
    this.colorMode = values.colorMode as RibbonColorMode;
    this.setUniformColor(values.uniformColor as Rgb);
    this.setHelixColor(values.helixColor as Rgb);
    this.setSheetColor(values.sheetColor as Rgb);
    this.setCoilColor(values.coilColor as Rgb);
    this.widthScale = values.widthScale as number;
    this.smoothness = values.smoothness as number;
    this.opacity = values.opacity as number;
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
    return DrawRibbonModifier.isPolymerFrame(frame);
  }

  static isPolymerFrame(frame: Frame): boolean {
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
      if (POLYMER_NAMES.has(names[i].trim())) return true;
    }
    return false;
  }

  apply(input: Frame, ctx: PipelineContext): Frame {
    if (!DrawRibbonModifier.isPolymerFrame(input)) return input;
    if (!input.has("atoms")) return input;
    const atoms = input.get("atoms");
    const n = atoms.nRows;
    if (n === 0) return input;

    const x = atoms.copy("x") as Float64Array;
    const y = atoms.copy("y") as Float64Array;
    const z = atoms.copy("z") as Float64Array;
    const names = atoms.copy("name") as string[];
    const chainIds = readRibbonChainIds(atoms);
    // Null for the atoms of a structure whose file states none, when another
    // structure in the frame does.
    const stated = atoms.has("secondary_structure")
      ? (atoms.copy("secondary_structure") as string[])
      : undefined;
    const statedValid = stated && atoms.validity("secondary_structure");

    // Residues are molrs Hierarchy's — (chain, res_id, icode), as `byres`
    // groups them — so an insertion-code residue keeps its own trace point.
    const residues: Residue[] = [];
    const nucleotides: Nucleotide[] = [];
    const hierarchy = new Hierarchy(input);
    try {
      for (let r = 0; r < hierarchy.nResidues; r++) {
        const members = hierarchy.residueAtoms(r);
        const chainId = chainIds[members[0]];
        const residue: Residue = {
          chainId,
          resSeq: hierarchy.residueId(r),
          resName: hierarchy.residueName(r),
          ca: undefined,
          c: undefined,
          n: undefined,
          o: undefined,
          ss: "coil",
        };
        const nucleotide = nucleotideOf(
          residue,
          Array.from(members, (i) => names[i]),
          (k) => ({ x: x[members[k]], y: y[members[k]], z: z[members[k]] }),
        );
        if (nucleotide) {
          nucleotides.push(nucleotide);
          continue;
        }
        const first = members[0];
        if (stated && statedValid?.[first] !== 0) {
          residue.stated = stated[first];
        }
        for (const i of members) {
          const atomName = names[i].trim();
          if (!BACKBONE_NAMES.has(atomName)) continue;
          const atom = {
            x: x[i],
            y: y[i],
            z: z[i],
            atomName,
            resName: residue.resName,
            chainId,
            resSeq: residue.resSeq,
          };
          if (atomName === "CA") residue.ca = atom;
          else if (atomName === "O") residue.o = atom;
          else if (atomName === "C") residue.c = atom;
          else if (atomName === "N") residue.n = atom;
        }
        residues.push(residue);
      }
    } finally {
      hierarchy.free();
    }

    const rows: Residue[] = [];
    for (const r of residues) if (r.ca) rows.push(r);
    rows.sort(
      (a, b) => a.chainId.localeCompare(b.chainId) || a.resSeq - b.resSeq,
    );

    splitChainsAtBreaks(rows, input.box, chainIds);
    assignSecondaryStructureAuto(rows);
    writeResidueRows(input, rows);

    ctx.object.artist.drawRibbon(
      input,
      this.currentStyle(),
      nucleicStrands(nucleotides),
    );
    return input;
  }

  applyVisibility(object: MolecularObject, visible: boolean): void {
    object.artist.ribbonRenderer.setVisible(visible);
  }
}
