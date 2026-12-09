import { Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { hMatrixFromLammps } from "../io/box_lammps";
import { hasPresentBox, shouldDrawBox } from "../io/box_presence";
import type { MolecularObject } from "../scene/molecular_object";
import { BaseModifier, ModifierCapability } from "./modifier";
import type { ModifierSchema } from "./param_schema";
import type { PipelineContext } from "./types";

export { hMatrixFromLammps } from "../io/box_lammps";

/**
 * Whether a freshly auto-attached Simulation cell should start **enabled**
 * (checkbox on). Placeholder EM cells (`1×1×1`) still match / attach so the
 * step exists under the file loader, but default `enabled = false` — same
 * path as the user unchecking the row (no special "draw skip" branch).
 */
export function defaultSimulationCellEnabled(frame: {
  box?: import("@molcrafts/molvis-core/molrs").Box;
}): boolean {
  return shouldDrawBox(frame.box);
}

/**
 * User-editable cell in LAMMPS triclinic style:
 * `lx ly lz xy xz yz` (+ origin + PBC flags).
 *
 * Tilts match molrs `Box.tilts()` / LAMMPS (`xy`, `xz`, `yz` in Å).
 */
export interface DrawBoxSpec {
  lengths: [number, number, number];
  /** LAMMPS tilt factors `[xy, xz, yz]` in Å. */
  tilts: [number, number, number];
  origin: [number, number, number];
  pbc: [boolean, boolean, boolean];
}

/**
 * Auto-attaches when the frame carries a simulation box, or when the user
 * adds a manual cell via the pipeline picker.
 *
 * **Two roles**
 * - **Visual** — draws the wireframe (`Draws` capability).
 * - **Data** — a *manual* box is a user-defined lattice: `apply` writes it
 *   onto the working frame as `frame.box` so every downstream consumer
 *   (Wrap PBC, bond MI, analysis, RDF, …) sees the same cell. Pipeline
 *   {@link executionOrder} promotes modifiers with
 *   {@link providesFrameBox} ahead of pure geometry transforms.
 *
 * `thicknessScale` rides on top of the camera-distance-aware edge
 * width — small/large values keep the wireframe legible at zoom
 * extremes that the auto-thickness alone can't cover.
 */
const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

export class DrawBoxModifier extends BaseModifier {
  /** Stable type id: what a saved project records. */
  static readonly TYPE: string = "simulation-cell";
  /** OVITO-style visual-element name (not "Draw …"). */
  static readonly NAME = "Simulation cell";
  private _thicknessScale = 1.0;
  /** Edge colour `#RRGGBB`; `null` follows the theme. */
  private _color: string | null = null;
  private _manualBox: DrawBoxSpec | null = null;
  /** Fingerprint of the last drawn cell; `"position"` skips a rebuild. */
  private _lastBoxKey: string | null = null;

  constructor(id = "draw-box", manualBox?: DrawBoxSpec | null) {
    super(id, DrawBoxModifier.NAME, new Set([ModifierCapability.Draws]));
    this.manualBox = manualBox ?? null;
  }

  /**
   * Edge look only. A manual lattice is not a parameter: it is frame data the
   * cell panel and `SetSceneBoxCommand` own.
   */
  readonly schema: ModifierSchema = {
    params: {
      thicknessScale: {
        kind: "number",
        label: "Edge thickness",
        description: "Multiplier on the camera-aware edge width",
        default: 1,
        min: 0,
        minExclusive: true,
        unit: "×",
      },
      color: {
        kind: "color",
        label: "Color",
        description: "Edge colour; null follows the theme",
        default: null,
        nullable: true,
      },
    },
    io: { reads: [], writes: [], produces: ["drawing"] },
  };

  matches(frame: Frame): boolean {
    // Attach whenever a cell exists (including EM 1×1×1 placeholders).
    // Auto-attach then sets `enabled` via {@link defaultSimulationCellEnabled}
    // so placeholder cells land with the checkbox **off** (same path as
    // the user disabling the modifier — not a separate draw skip).
    return this._manualBox !== null || hasPresentBox(frame.box);
  }

  /**
   * True when this modifier owns a user-defined cell that must be written
   * onto the working frame. Pipeline execution promotes these ahead of
   * pure geometry transforms so `frame.box` is populated first.
   */
  get providesFrameBox(): boolean {
    return this._manualBox !== null;
  }

  get thicknessScale(): number {
    return this._thicknessScale;
  }
  set thicknessScale(value: number) {
    if (this._thicknessScale === value) return;
    this._thicknessScale = value;
  }

  /** Edge colour `#RRGGBB` (VESTA draws the cell dark on white); `null` = theme. */
  get color(): string | null {
    return this._color;
  }
  set color(value: string | null) {
    if (value !== null && !HEX_COLOR.test(value)) {
      throw new Error(`Simulation cell: color must be #RRGGBB, got ${value}`);
    }
    this._color = value === null ? null : value.toLowerCase();
  }

  get manualBox(): DrawBoxSpec | null {
    return this._manualBox
      ? {
          lengths: [...this._manualBox.lengths],
          tilts: [...this._manualBox.tilts],
          origin: [...this._manualBox.origin],
          pbc: [...this._manualBox.pbc],
        }
      : null;
  }

  set manualBox(value: DrawBoxSpec | null) {
    this._manualBox = value
      ? {
          lengths: [...value.lengths],
          tilts: [...(value.tilts ?? [0, 0, 0])],
          origin: [...value.origin],
          pbc: [...value.pbc],
        }
      : null;
  }

  /**
   * The data half of this step: `input` with the manual cell, or `input`
   * itself without one. {@link apply} paints on top of it; an evaluation
   * that paints nothing runs only this.
   */
  withFrameBox(input: Frame): Frame {
    const owned = this.createManualBox();
    return owned ? frameWithBox(input, owned) : input;
  }

  apply(input: Frame, ctx: PipelineContext): Frame {
    // Manual box is frame data first, wireframe second. Always write
    // `frame.box` when the user defined a cell — even if the box mesh is
    // hidden — so Wrap PBC / analysis / bond MI keep working.
    //
    // Only free a Box we constructed ourselves. `input.box` is a
    // frame-owned getter handle — free() corrupts the frame's shared box
    // data for later reads (see memory: project_molrs_handle_ownership).
    const frame = this.withFrameBox(input);

    // Visibility of this step is solely `this.enabled` + applyVisibility
    // (pipeline skips apply when disabled). No parallel "shouldDraw" gate.
    if (!ctx.object.services.styleManager.getShowBox()) {
      this._lastBoxKey = null;
      ctx.object.artist.drawBox(undefined);
      return frame;
    }
    const key = this.drawnKey(frame.box);
    if (
      ctx.changeKind === "position" &&
      key !== null &&
      key === this._lastBoxKey
    ) {
      return frame;
    }
    this._lastBoxKey = key;
    ctx.object.artist.drawBox(frame.box, this.edgeStyle());
    return frame;
  }

  applyVisibility(object: MolecularObject, visible: boolean): void {
    if (!visible) {
      // Same clear path as apply() when the step is off / showBox false.
      this._lastBoxKey = null;
      object.artist.drawBox(undefined);
      return;
    }

    // Prefer the mesh apply() just built. Do **not** re-draw from
    // `system.frame.box` — that is the trajectory cell and would clobber a
    // user lattice written during pipeline compute.
    const boxMesh = object.artist.boxMesh;
    if (boxMesh) {
      boxMesh.setEnabled(true);
      return;
    }

    // Mesh never built (e.g. started enabled=false for an EM 1×1×1 cell,
    // then the user checks the box). Build from the manual lattice when
    // present; otherwise fall back to the system frame cell.
    if (!object.services.styleManager.getShowBox()) return;
    if (this._manualBox) {
      const box = this.createManualBox();
      if (!box) return;
      try {
        object.artist.drawBox(box, this.edgeStyle());
      } finally {
        // drawBox only samples corners — free the temporary we own.
        box.free();
      }
      return;
    }
    const frameBox = object.system.frame?.box;
    if (frameBox) {
      object.artist.drawBox(frameBox, this.edgeStyle());
    }
  }

  /**
   * Draw `box` in this cell's edge style outside a pipeline run — a scene
   * cell edit (`SetSceneBoxCommand`: draw_box, a placed frame's box, their
   * undo). The drawn cell is recorded as the last one, so the next
   * position-only run redraws whenever its cell differs from what is on
   * screen instead of trusting the cell this step itself last drew.
   * `box` is only read; `undefined` (or a placeholder cell) clears it.
   */
  drawOutsidePipeline(object: MolecularObject, box: Box | undefined): void {
    const shown = shouldDrawBox(box) ? box : undefined;
    this._lastBoxKey = this.drawnKey(shown?.clone());
    object.artist.drawBox(shown, this.edgeStyle());
  }

  /** Fingerprint of `box` drawn in this style; frees `box` (an owned copy). */
  private drawnKey(box: Box | undefined): string | null {
    const shape = boxFingerprint(box, this._thicknessScale);
    return shape === null ? null : `${shape}:${this._color}`;
  }

  private edgeStyle(): { thicknessScale: number; color?: string } {
    return {
      thicknessScale: this._thicknessScale,
      ...(this._color === null ? {} : { color: this._color }),
    };
  }

  /**
   * Build a molrs Box from the LAMMPS-style manual lattice.
   * Caller owns the return value (apply transfers it onto the frame).
   */
  createManualBox(): Box | undefined {
    if (!this._manualBox) return undefined;
    const { lengths, tilts, origin, pbc } = this._manualBox;
    const h = hMatrixFromLammps(lengths, tilts);
    return new Box(Cell.matrix(h), Float64Array.from(origin), [
      pbc[0],
      pbc[1],
      pbc[2],
    ]);
  }
}

/**
 * A new Frame with `input`'s blocks and metadata and `box` as its cell
 * (`undefined`: no cell). `input` is only read. Ownership of `box` moves to
 * the returned frame — do not free it afterwards.
 */
export function frameWithBox(input: Frame, box: Box | undefined): Frame {
  const result = new Frame();
  for (const name of input.keys()) {
    const block = input.has(name) ? input.get(name) : undefined;
    if (block) result.set(name, block);
  }
  for (const key of input.metaKeys()) {
    const value = input.getMeta(key);
    if (value !== undefined) result.setMeta(key, value);
  }
  if (box) result.box = box;
  return result;
}

function boxFingerprint(
  box: Box | undefined,
  thicknessScale: number,
): string | null {
  if (!box) return null;
  const hArr = box.h();
  const originArr = box.origin();
  try {
    const h = hArr.toCopy();
    const origin = originArr.toCopy();
    return `${thicknessScale}:${Array.from(h).join(",")}:${Array.from(origin).join(",")}`;
  } finally {
    hArr.free();
    originArr.free();
    box.free();
  }
}
