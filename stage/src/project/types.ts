/**
 * MolVis local project file — OVITO-style “document”, not a GPU dump.
 *
 * Reconstruction rule: **DataSource is the only molecular source of truth**.
 * The pipeline is a recipe applied on top; camera/view are view-state only.
 * Binary wire frames (when embedded) are logical molrs columns, not impostor
 * buffers.
 */

import type { CategoricalThemeId } from "../artist/categorical_theme";
import type {
  ElementColors,
  ElementPaletteId,
} from "../artist/element_palette";
import type { MaterialStyle } from "../artist/material";
import type {
  BondColorMode,
  RepresentationStyle,
} from "../artist/representation";
import type { CameraPosePayload, CameraProjection } from "../camera/control";
import type { SavedMeasurements } from "../measure/measurements";
import type { SourceReference } from "../pipeline/data_source";
import type { NamedSelection } from "../scene/named_selections";
import type { LayerStyle } from "../scene/representation_layers";
import type {
  EffectsSettings,
  GridConfig,
  LightingSettings,
} from "../settings";
export const MOLVIS_PROJECT_FORMAT = "molvis.project/v3" as const;

/** What a saved project file's name ends with. */
export const PROJECT_FILE_SUFFIX = ".molvis.json";

/** Whether `filename` names a project file rather than molecular data. */
export function isProjectPath(filename: string): boolean {
  return filename.trim().toLowerCase().endsWith(PROJECT_FILE_SUFFIX);
}

/** `type` of a pipeline row that is a data source, not a modifier. */
export const DATA_SOURCE_TYPE = "data-source";

/** One portable binary buffer (base64) referenced by wire columns. */
export interface PortableBuffer {
  /** Base64 of an ArrayBuffer (column payload). */
  base64: string;
}

/**
 * Wire frame with buffers inlined for JSON file storage.
 * Same block/column layout as RPC {@link EncodedFrame}, but buffers are
 * embedded instead of side-channel BinaryResult parts.
 */
export interface PortableFrame {
  blocks: Record<string, unknown>;
  box?: unknown;
  buffers: PortableBuffer[];
}

export interface ProjectDataSourcePayload {
  /** Constructor name used on hydrate (`FileDataSource`, …). */
  typeName?: string;
  filename: string;
  sourceType: "file" | "empty" | "backend";
  contributedBlocks: string[];
  /**
   * The source's frames. Empty when it is saved by {@link reference} only:
   * a load reads them from there.
   */
  frames: PortableFrame[];
  /** Where the data can be read again; see `DataSource.reference`. */
  reference?: SourceReference;
}

export interface ProjectPipelineEntry {
  id: string;
  /**
   * The modifier's stable type id (`Modifier.typeId`, the registry key), or
   * {@link DATA_SOURCE_TYPE}. Never a display name: renaming a modifier
   * does not break a file.
   */
  type: string;
  /**
   * Version of the saved {@link params}' schema (`schemaVersion`); older
   * records are upgraded by the modifier's migrations. Absent: 1.
   */
  version?: number;
  /** Display name when saved — for messages about a type that is missing. */
  name?: string;
  enabled: boolean;
  selection_scope_id: string | null;
  source_owner_id: string | null;
  /** A selection producer's `#rrggbb` highlight, when it has one. */
  highlightColor?: string;
  /** Present when type === {@link DATA_SOURCE_TYPE}. */
  dataSource?: ProjectDataSourcePayload;
  /**
   * The modifier's declared parameters (`Modifier.params()`). Restored
   * leniently: a field that breaks the schema keeps its default, with a
   * warning.
   */
  params?: Record<string, unknown>;
}

export interface ProjectViewState {
  camera: CameraPosePayload;
  /** Camera projection; absent in projects saved before it was kept (perspective). */
  projection?: CameraProjection;
  representation: RepresentationStyle;
  showBox: boolean;
  coloring: {
    categoricalTheme: CategoricalThemeId;
    bondColorMode: BondColorMode;
    /** Element colour table; absent in projects saved before it was kept. */
    elementPalette?: ElementPaletteId;
    /** Per-element colour overrides on top of {@link elementPalette}. */
    elementColors?: ElementColors;
  };
  materials: { atom: MaterialStyle; bond: MaterialStyle };
  lighting: LightingSettings;
  effects: EffectsSettings;
  background: string;
}

/** An object's placement: its root node's transform. */
export interface ProjectTransform {
  position: [number, number, number];
  /** Unit quaternion, `[x, y, z, w]`. */
  rotation: [number, number, number, number];
  scaling: [number, number, number];
}

/** One representation layer (`object.layers`), in drawing order. */
export interface ProjectLayer {
  name: string;
  selection: string | null;
  representation: RepresentationStyle;
  style: LayerStyle;
  visible: boolean;
}

/** One molecular object: its data, recipe and how it is shown. */
export interface ProjectObject {
  id: string;
  name: string;
  visible: boolean;
  transform: ProjectTransform;
  /** Pipeline in execution order: data sources, then modifiers. */
  pipeline: ProjectPipelineEntry[];
  /** Named selections, in creation order. */
  selections: NamedSelection[];
  layers: ProjectLayer[];
  /** Playhead: the frame shown when saved. */
  frame: number;
  /** Atoms wrapped into the periodic cell. */
  wrap: boolean;
}

/**
 * An overlay the user added: a registered overlay type or an atom mark,
 * rebuilt from the props it was made from.
 */
export interface ProjectOverlay {
  type: string;
  props: Record<string, unknown>;
  visible: boolean;
}

/** Scene-wide settings a project carries; device settings stay local. */
export interface ProjectSettings {
  grid: GridConfig;
}

/**
 * Full project document for local export/import (browser download / IDB).
 */
export interface MolvisProject {
  format: typeof MOLVIS_PROJECT_FORMAT;
  /** Schema bump when fields become required. */
  version: 3;
  createdAt: string;
  /** Human label (download basename stem). */
  title?: string;
  view: ProjectViewState;
  settings: ProjectSettings;
  /** The scene's objects; the first is the primary. At least one. */
  objects: ProjectObject[];
  /** Overlays in the order they were added; derived ones are not saved. */
  overlays: ProjectOverlay[];
  /** Measurements between primary atoms, measured again on load. */
  measurements: SavedMeasurements;
  /** Plugin state by namespaced provider id; see `registerProjectState`. */
  plugins: Record<string, unknown>;
}
