import { AddHydrogensModifier } from "../modifiers/AddHydrogensModifier";
import { AffineTransformationModifier } from "../modifiers/AffineTransformationModifier";
import { AssignColorModifier } from "../modifiers/AssignColorModifier";
import { AtomColorModifier } from "../modifiers/AtomColorModifier";
import { BoundaryModifier } from "../modifiers/BoundaryModifier";
import { CameraTrackModifier } from "../modifiers/CameraTrackModifier";
import { CenterOfMassModifier } from "../modifiers/CenterOfMassModifier";
import { ClusterModifier } from "../modifiers/ClusterModifier";
import { ColorByPropertyModifier } from "../modifiers/ColorByPropertyModifier";
import { ColorByTypeModifier } from "../modifiers/ColorByTypeModifier";
import { ComputeBondsModifier } from "../modifiers/ComputeBondsModifier";
import { ComputePropertyModifier } from "../modifiers/ComputePropertyModifier";
import { CoordinationPolyhedraModifier } from "../modifiers/CoordinationPolyhedraModifier";
import { DeleteSelectedModifier } from "../modifiers/DeleteSelectedModifier";
import { DisplacementVectorsModifier } from "../modifiers/DisplacementVectorsModifier";
import { EditTypesModifier } from "../modifiers/EditTypesModifier";
import { ExpandSelectionModifier } from "../modifiers/ExpandSelectionModifier";
import { ExpressionSelectionModifier } from "../modifiers/ExpressionSelectionModifier";
import { FreezePropertyModifier } from "../modifiers/FreezePropertyModifier";
import { GenerateConformerModifier } from "../modifiers/GenerateConformerModifier";
import { HideHydrogensModifier } from "../modifiers/HideHydrogensModifier";
import { HideSelectionModifier } from "../modifiers/HideSelectionModifier";
import { InvertSelectionModifier } from "../modifiers/InvertSelectionModifier";
import { MolecularSurfaceModifier } from "../modifiers/MolecularSurfaceModifier";
import { OptimizeGeometryModifier } from "../modifiers/OptimizeGeometryModifier";
import { RadiusOfGyrationModifier } from "../modifiers/RadiusOfGyrationModifier";
import { ReplicateModifier } from "../modifiers/ReplicateModifier";
import { SelectMaskModifier } from "../modifiers/SelectMaskModifier";
import {
  ClearSelectionModifier,
  SelectModifier,
} from "../modifiers/SelectModifier";
import { SelectOverlappingModifier } from "../modifiers/SelectOverlappingModifier";
import { SelectTypeModifier } from "../modifiers/SelectTypeModifier";
import { SliceModifier } from "../modifiers/SliceModifier";
import { SmoothTrajectoryModifier } from "../modifiers/SmoothTrajectoryModifier";
import { SolidLiquidModifier } from "../modifiers/SolidLiquidModifier";
import { SteinhardtOrderModifier } from "../modifiers/SteinhardtOrderModifier";
import { TrajectoryLinesModifier } from "../modifiers/TrajectoryLinesModifier";
import { TransparentSelectionModifier } from "../modifiers/TransparentSelectionModifier";
import { UnwrapTrajectoriesModifier } from "../modifiers/UnwrapTrajectoriesModifier";
import { VectorFieldModifier } from "../modifiers/VectorFieldModifier";
import { BondColumnRemapModifier } from "./bond_column_remap";
import { DrawAtomModifier } from "./draw_atom";
import { DrawBondModifier } from "./draw_bond";
import { DrawBoxModifier } from "./draw_box";
import { DrawRibbonModifier } from "./draw_ribbon";
import { DrawSurfaceModifier } from "./draw_surface";
import { IsosurfaceModifier } from "./isosurface";
import { MeshOverlayModifier } from "./mesh_overlay";
import type { Modifier } from "./modifier";
import { VolumeCloudModifier } from "./volume_cloud";

// Type for a modifier factory function
export type ModifierFactory = () => Modifier;

/**
 * Add-menu groups — **same folders as OVITO** (minus Python).
 *
 * | Group | Who belongs |
 * |-------|-------------|
 * | Selection | produce / act on a selection set |
 * | Modification | topology / coordinate / filter / property edits |
 * | Coloring | per-atom color writers |
 * | Structure identification | local structure / order → columns (molrs) |
 * | Visualization | bonds, cell, surfaces, polyhedra, trajectory lines, … |
 * | Analysis | pipeline property compute that feeds viz (e.g. displacements) |
 *
 * Chart-only analyses (RDF, MSD, histograms, …) stay in the **left Analysis
 * panel**, not here — they do not change the scene by themselves.
 *
 * Auto-attach visual elements stay registered (`userAddable: false`) so load
 * paths and RPC still resolve them; they are omitted from the Add menu.
 */
export const MODIFIER_CATEGORIES = [
  "Selection",
  "Modification",
  "Coloring",
  "Structure identification",
  "Visualization",
  "Analysis",
] as const;

export type ModifierCategory = (typeof MODIFIER_CATEGORIES)[number];

/** One registered modifier type. */
export interface RegistryEntry {
  /** Stable type id: what projects record; the modifiers report it as `typeId`. */
  readonly type: string;
  /** Display name: the Add menu, RPC and backend state-sync use it. */
  readonly name: string;
  readonly category: string;
  readonly factory: ModifierFactory;
  /**
   * When false, kept for auto-attach / programmatic / RPC use but omitted
   * from the page Add-modifier menu. Default true.
   */
  readonly userAddable?: boolean;
  /**
   * A former name of a type registered under another: resolvable by name,
   * never listed for its type, never in the menu or auto-attached.
   */
  readonly legacy?: boolean;
}

/**
 * Module-level counter for deterministic modifier IDs.
 * Avoids non-deterministic Date.now() patterns.
 */
let _idCounter = 0;

/**
 * Generate a deterministic modifier ID with the given prefix.
 */
export function nextModifierId(prefix: string): string {
  return `${prefix}-${++_idCounter}`;
}

/**
 * Surface modifiers that were absorbed into {@link MolecularSurfaceModifier}.
 * `Gaussian density surface` and OVITO's `Construct surface mesh` were the
 * same Gaussian-density code path with different default grids; they survive
 * as named presets rather than as separate classes.
 */
const LEGACY_SURFACE_PRESETS = [
  {
    name: "Gaussian density surface",
    idPrefix: "gaussian-density-surface",
    gaussian: { resolution: 0.6, sigma: 1 },
  },
  {
    name: "Construct surface mesh",
    idPrefix: "construct-surface",
    gaussian: { resolution: 0.4, sigma: 1.2 },
  },
] as const;

// biome-ignore lint/complexity/noStaticOnlyClass: ModifierRegistry is a singleton registry pattern used across the app
export class ModifierRegistry {
  private static entries: RegistryEntry[] = [];
  private static _defaultsRegistered = false;

  /**
   * Add `entry`, replacing the one of the same type (or, for a legacy name,
   * the same name) so a plugin reload is idempotent. A name is one type's:
   * claiming another type's name throws.
   */
  static register(entry: RegistryEntry): void {
    const owner = ModifierRegistry.byName(entry.name);
    if (owner && owner.type !== entry.type) {
      throw new Error(
        `modifier name "${entry.name}" belongs to type "${owner.type}", not "${entry.type}"`,
      );
    }
    const same = (e: RegistryEntry) =>
      entry.legacy
        ? e.legacy === true && e.name === entry.name
        : !e.legacy && e.type === entry.type;
    const normalized: RegistryEntry = {
      ...entry,
      userAddable: !entry.legacy && (entry.userAddable ?? true),
      legacy: entry.legacy ?? false,
    };
    const index = ModifierRegistry.entries.findIndex(same);
    if (index >= 0) ModifierRegistry.entries[index] = normalized;
    else ModifierRegistry.entries.push(normalized);
  }

  /** Remove a type and its legacy names. */
  static unregister(type: string): boolean {
    const before = ModifierRegistry.entries.length;
    ModifierRegistry.entries = ModifierRegistry.entries.filter(
      (e) => e.type !== type,
    );
    return ModifierRegistry.entries.length < before;
  }

  /** The entry that builds `type`. */
  static byType(type: string): RegistryEntry | undefined {
    return ModifierRegistry.entries.find((e) => !e.legacy && e.type === type);
  }

  /** The entry a display name, current or legacy, resolves to. */
  static byName(name: string): RegistryEntry | undefined {
    return ModifierRegistry.entries.find((e) => e.name === name);
  }

  /** Every entry, legacy names included. */
  static getAvailableModifiers(): ReadonlyArray<RegistryEntry> {
    return ModifierRegistry.entries;
  }

  /** One entry per type, without legacy names. */
  static types(): ReadonlyArray<RegistryEntry> {
    return ModifierRegistry.entries.filter((e) => !e.legacy);
  }

  /** Entries shown in the page Add-modifier menu (excludes auto-attach-only). */
  static getUserAddableModifiers(): ReadonlyArray<RegistryEntry> {
    return ModifierRegistry.entries.filter((e) => e.userAddable);
  }

  static initialize() {
    if (ModifierRegistry._defaultsRegistered) return;
    ModifierRegistry._defaultsRegistered = true;
    // Note: DataSource subclasses (FileDataSource /
    // MemoryDataSource) are intentionally NOT registered here. They are
    // not user-addable from the modifier picker; they enter the
    // pipeline only via file ingress (`io/loadFileContent`,
    // `io/loadFileStream`) or RPC (`scene.add_data_source`).

    // ── Selection ───────────────────────────────────────────────────
    // Selection = "xx selection" style ops (produce or consume selection).
    // OVITO Selection group: Expression / Clear / Invert / Select Type /
    // Expand / Hide. Manual selection stays on Select mode → SelectModifier
    // (not Add-menu).
    ModifierRegistry.register({
      type: ExpressionSelectionModifier.TYPE,
      name: "Expression Select",
      category: "Selection",
      factory: () =>
        new ExpressionSelectionModifier(nextModifierId("expr-sel"), ""),
    });
    ModifierRegistry.register({
      type: ClearSelectionModifier.TYPE,
      name: ClearSelectionModifier.NAME,
      category: "Selection",
      factory: () => new ClearSelectionModifier(nextModifierId("clear-sel")),
    });
    ModifierRegistry.register({
      type: InvertSelectionModifier.TYPE,
      name: InvertSelectionModifier.NAME,
      category: "Selection",
      factory: () => new InvertSelectionModifier(nextModifierId("invert-sel")),
    });
    ModifierRegistry.register({
      type: SelectTypeModifier.TYPE,
      name: SelectTypeModifier.NAME,
      category: "Selection",
      factory: () => new SelectTypeModifier(nextModifierId("select-type")),
    });
    ModifierRegistry.register({
      type: ExpandSelectionModifier.TYPE,
      name: ExpandSelectionModifier.NAME,
      category: "Selection",
      factory: () => new ExpandSelectionModifier(nextModifierId("expand-sel")),
    });
    ModifierRegistry.register({
      type: SelectMaskModifier.TYPE,
      name: SelectMaskModifier.NAME,
      category: "Selection",
      factory: () => new SelectMaskModifier(nextModifierId("select-mask")),
    });
    ModifierRegistry.register({
      type: SelectOverlappingModifier.TYPE,
      name: SelectOverlappingModifier.NAME,
      category: "Selection",
      factory: () =>
        new SelectOverlappingModifier(nextModifierId("select-overlap")),
    });
    ModifierRegistry.register({
      type: HideSelectionModifier.TYPE,
      name: "Hide Selection",
      category: "Selection",
      factory: () => new HideSelectionModifier(),
    });

    // ── Modification ────────────────────────────────────────────────
    ModifierRegistry.register({
      type: SliceModifier.TYPE,
      name: "Slice",
      category: "Modification",
      factory: () => new SliceModifier(),
    });
    ModifierRegistry.register({
      type: AffineTransformationModifier.TYPE,
      name: AffineTransformationModifier.NAME,
      category: "Modification",
      factory: () =>
        new AffineTransformationModifier(nextModifierId("affine-transform")),
    });
    ModifierRegistry.register({
      type: ReplicateModifier.TYPE,
      name: ReplicateModifier.NAME,
      category: "Modification",
      factory: () => new ReplicateModifier(nextModifierId("replicate")),
    });
    // VESTA boundary: auto-attaches to a crystal cell (`matches`), and is
    // user-addable to any periodic frame.
    ModifierRegistry.register({
      type: BoundaryModifier.TYPE,
      name: BoundaryModifier.NAME,
      category: "Modification",
      factory: () => new BoundaryModifier(nextModifierId("boundary")),
    });
    ModifierRegistry.register({
      type: UnwrapTrajectoriesModifier.TYPE,
      name: UnwrapTrajectoriesModifier.NAME,
      category: "Modification",
      factory: () =>
        new UnwrapTrajectoriesModifier(nextModifierId("unwrap-traj")),
    });
    ModifierRegistry.register({
      type: SmoothTrajectoryModifier.TYPE,
      name: SmoothTrajectoryModifier.NAME,
      category: "Modification",
      factory: () =>
        new SmoothTrajectoryModifier(nextModifierId("smooth-traj")),
    });
    ModifierRegistry.register({
      type: ComputePropertyModifier.TYPE,
      name: ComputePropertyModifier.NAME,
      category: "Modification",
      factory: () =>
        new ComputePropertyModifier(nextModifierId("compute-prop")),
    });
    ModifierRegistry.register({
      type: FreezePropertyModifier.TYPE,
      name: FreezePropertyModifier.NAME,
      category: "Modification",
      factory: () => new FreezePropertyModifier(nextModifierId("freeze-prop")),
    });
    ModifierRegistry.register({
      type: EditTypesModifier.TYPE,
      name: EditTypesModifier.NAME,
      category: "Modification",
      factory: () => new EditTypesModifier(nextModifierId("edit-types")),
    });
    ModifierRegistry.register({
      type: DeleteSelectedModifier.TYPE,
      name: "Delete Selected",
      category: "Modification",
      factory: () => new DeleteSelectedModifier(),
    });
    ModifierRegistry.register({
      type: HideHydrogensModifier.TYPE,
      name: "Hide Hydrogens",
      category: "Modification",
      factory: () => new HideHydrogensModifier(),
    });
    // The structure a drawing or a SMILES string enters the pipeline as is
    // flat and has no explicit hydrogens; these steps make it a 3D molecule,
    // in the order the user lists them.
    ModifierRegistry.register({
      type: AddHydrogensModifier.TYPE,
      name: AddHydrogensModifier.NAME,
      category: "Modification",
      factory: () => new AddHydrogensModifier(nextModifierId("add-hydrogens")),
    });
    ModifierRegistry.register({
      type: GenerateConformerModifier.TYPE,
      name: GenerateConformerModifier.NAME,
      category: "Modification",
      factory: () =>
        new GenerateConformerModifier(nextModifierId("generate-conformer")),
    });
    ModifierRegistry.register({
      type: OptimizeGeometryModifier.TYPE,
      name: OptimizeGeometryModifier.NAME,
      category: "Modification",
      factory: () =>
        new OptimizeGeometryModifier(nextModifierId("optimize-geometry")),
    });

    // ── Coloring ────────────────────────────────────────────────────
    ModifierRegistry.register({
      type: ColorByPropertyModifier.TYPE,
      name: "Color by Property",
      category: "Coloring",
      factory: () => new ColorByPropertyModifier(),
    });
    ModifierRegistry.register({
      type: ColorByTypeModifier.TYPE,
      name: ColorByTypeModifier.NAME,
      category: "Coloring",
      factory: () => new ColorByTypeModifier(nextModifierId("color-by-type")),
    });
    ModifierRegistry.register({
      type: AssignColorModifier.TYPE,
      name: "Assign Color",
      category: "Coloring",
      factory: () => new AssignColorModifier(),
    });

    // ── Structure identification (OVITO group; molrs backends only) ──
    // Chart-only bond-order θ/φ stays left Analysis, not here.
    ModifierRegistry.register({
      type: SteinhardtOrderModifier.TYPE,
      name: SteinhardtOrderModifier.NAME,
      category: "Structure identification",
      factory: () => new SteinhardtOrderModifier(nextModifierId("steinhardt")),
    });
    ModifierRegistry.register({
      type: SolidLiquidModifier.TYPE,
      name: SolidLiquidModifier.NAME,
      category: "Structure identification",
      factory: () => new SolidLiquidModifier(nextModifierId("solid-liquid")),
    });

    // ── Analysis (OVITO group — scene-feeding property compute) ─────
    // Pure charts (RDF/MSD/…) remain left Analysis panel only.
    ModifierRegistry.register({
      type: DisplacementVectorsModifier.TYPE,
      name: DisplacementVectorsModifier.NAME,
      category: "Analysis",
      factory: () =>
        new DisplacementVectorsModifier(nextModifierId("displacement")),
    });
    ModifierRegistry.register({
      type: ClusterModifier.TYPE,
      name: ClusterModifier.NAME,
      category: "Analysis",
      factory: // Slot is fixed at construction for menu adds; page reassigns free slot
        // via createClusterModifier / nextClusterSlot when needed.
        () => new ClusterModifier(nextModifierId("cluster"), 1),
    });
    ModifierRegistry.register({
      type: CenterOfMassModifier.TYPE,
      name: CenterOfMassModifier.NAME,
      category: "Analysis",
      factory: () => new CenterOfMassModifier(nextModifierId("com")),
    });
    ModifierRegistry.register({
      type: RadiusOfGyrationModifier.TYPE,
      name: RadiusOfGyrationModifier.NAME,
      category: "Analysis",
      factory: () => new RadiusOfGyrationModifier(nextModifierId("rg")),
    });

    // ── Visualization (user-addable; OVITO names, not "Draw …") ─────
    ModifierRegistry.register({
      type: ComputeBondsModifier.TYPE,
      name: "Create bonds",
      category: "Visualization",
      factory: () => new ComputeBondsModifier(nextModifierId("compute-bonds")),
    });
    ModifierRegistry.register({
      type: DrawBondModifier.TYPE,
      name: DrawBondModifier.NAME,
      category: "Visualization",
      factory: () => new DrawBondModifier(),
    });
    ModifierRegistry.register({
      type: DrawBoxModifier.TYPE,
      name: DrawBoxModifier.NAME,
      category: "Visualization",
      factory: () => new DrawBoxModifier(),
    });
    ModifierRegistry.register({
      type: VectorFieldModifier.TYPE,
      name: VectorFieldModifier.NAME,
      category: "Visualization",
      factory: () => new VectorFieldModifier(nextModifierId("vector-field")),
    });
    ModifierRegistry.register({
      type: MolecularSurfaceModifier.TYPE,
      name: MolecularSurfaceModifier.NAME,
      category: "Visualization",
      factory: () =>
        new MolecularSurfaceModifier(nextModifierId("molecular-surface")),
    });
    // Legacy names for what are now two presets of Molecular surface. Kept
    // so backend state-sync and RPC calls that name them still resolve;
    // projects record the type and parameters instead.
    for (const preset of LEGACY_SURFACE_PRESETS) {
      ModifierRegistry.register({
        type: MolecularSurfaceModifier.TYPE,
        name: preset.name,
        category: "Visualization",
        factory: () => {
          const modifier = new MolecularSurfaceModifier(
            nextModifierId(preset.idPrefix),
          );
          modifier.setAlgorithm("gaussian");
          modifier.setGaussianParams(preset.gaussian);
          return modifier;
        },
        legacy: true,
      });
    }
    // Create bonds' draw companion: element-pair specs with `polyhedra` set
    // produce the polyhedra it paints. Registered (out of the Add menu) so
    // saved projects and state-sync rebuild it; an orphan would paint nothing.
    ModifierRegistry.register({
      type: CoordinationPolyhedraModifier.TYPE,
      name: CoordinationPolyhedraModifier.NAME,
      category: "Visualization",
      factory: () =>
        new CoordinationPolyhedraModifier(nextModifierId("coord-polyhedra")),
      userAddable: false,
    });
    ModifierRegistry.register({
      type: TrajectoryLinesModifier.TYPE,
      name: TrajectoryLinesModifier.NAME,
      category: "Visualization",
      factory: () => new TrajectoryLinesModifier(nextModifierId("traj-lines")),
    });
    ModifierRegistry.register({
      type: CameraTrackModifier.TYPE,
      name: CameraTrackModifier.NAME,
      category: "Visualization",
      factory: () => new CameraTrackModifier(nextModifierId("camera-track")),
    });

    ModifierRegistry.register({
      type: AtomColorModifier.TYPE,
      name: AtomColorModifier.NAME,
      category: "Coloring",
      factory: () => new AtomColorModifier(nextModifierId("atom-colors")),
      userAddable: false,
    });

    // ── Auto-attach only (visual elements; not in Add menu) ─────────
    ModifierRegistry.register({
      type: DrawAtomModifier.TYPE,
      name: DrawAtomModifier.NAME,
      category: "Visualization",
      factory: () => new DrawAtomModifier(),
      userAddable: false,
    });
    ModifierRegistry.register({
      type: DrawRibbonModifier.TYPE,
      name: DrawRibbonModifier.NAME,
      category: "Visualization",
      factory: () => new DrawRibbonModifier(),
      userAddable: false,
    });
    // Grid → marching-cubes level set. Auto-attaches when a grid block is
    // present; also user-addable so empty pipelines can stage the step. It
    // computes only — `addModifier` gives it a Draw surface companion.
    ModifierRegistry.register({
      type: IsosurfaceModifier.TYPE,
      name: IsosurfaceModifier.NAME,
      category: "Visualization",
      factory: () => new IsosurfaceModifier(nextModifierId("isosurface")),
    });
    // The name this step carried before it was split into producer + draw,
    // still accepted by backend state-sync and RPC.
    ModifierRegistry.register({
      type: IsosurfaceModifier.TYPE,
      name: "Create isosurface",
      category: "Visualization",
      factory: () => new IsosurfaceModifier(nextModifierId("isosurface")),
      legacy: true,
    });
    // An imported triangle mesh. Not user-addable: an empty one has no
    // geometry to paint, and geometry arrives only with a file
    // (`io.loadMeshOverlay`). Registered so project load and state-sync can
    // still rebuild the row.
    ModifierRegistry.register({
      type: MeshOverlayModifier.TYPE,
      name: MeshOverlayModifier.NAME,
      category: "Visualization",
      factory: () => new MeshOverlayModifier(nextModifierId("mesh")),
      userAddable: false,
    });
    // Every voxel as a point sprite. Not a surface, so not the shared draw:
    // a level set and a full-field cloud are different pictures.
    ModifierRegistry.register({
      type: VolumeCloudModifier.TYPE,
      name: VolumeCloudModifier.NAME,
      category: "Visualization",
      factory: () => new VolumeCloudModifier(nextModifierId("volume-cloud")),
    });
    // The shared painter. Producers attach one automatically, so it stays out
    // of the Add menu — an orphan Draw surface would have nothing to paint.
    ModifierRegistry.register({
      type: DrawSurfaceModifier.TYPE,
      name: DrawSurfaceModifier.NAME,
      category: "Visualization",
      factory: () => new DrawSurfaceModifier(nextModifierId("draw-surface")),
      userAddable: false,
    });
    // Transparency is particle display property, not an Add-menu item.
    ModifierRegistry.register({
      type: TransparentSelectionModifier.TYPE,
      name: "Transparent",
      category: "Coloring",
      factory: () => new TransparentSelectionModifier(),
      userAddable: false,
    });
    // Steps a scene holds without the Add menu offering them: a canvas
    // selection (Select mode) and the loader's bond-column remap. Registered
    // so a saved project rebuilds them.
    ModifierRegistry.register({
      type: SelectModifier.TYPE,
      name: "Select",
      category: "Selection",
      factory: () => new SelectModifier(nextModifierId("select"), []),
      userAddable: false,
    });
    ModifierRegistry.register({
      type: BondColumnRemapModifier.TYPE,
      name: BondColumnRemapModifier.NAME,
      category: "Modification",
      factory: () =>
        new BondColumnRemapModifier(nextModifierId("bond-column-remap")),
      userAddable: false,
    });
  }
}

export function registerDefaultModifiers(): void {
  ModifierRegistry.initialize();
}
