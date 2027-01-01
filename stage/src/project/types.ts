/**
 * MolVis local project file — OVITO-style “document”, not a GPU dump.
 *
 * Reconstruction rule: **DataSource is the only molecular source of truth**.
 * The pipeline is a recipe applied on top; camera/view are view-state only.
 * Binary wire frames (when embedded) are logical molrs columns, not impostor
 * buffers.
 */

import type { MaterialStyle } from "../artist/material";
import type {
  BondColorMode,
  RepresentationStyle,
} from "../artist/representation";
import type {
  CategoricalThemeId,
  ElementColors,
  ElementPaletteId,
} from "../artist/style_manager";
import type { CameraPosePayload, CameraProjection } from "../camera/control";
import type { EffectsSettings, LightingSettings } from "../settings";
import type { WireFrame } from "../transport/rpc/wire";
export const MOLVIS_PROJECT_FORMAT = "molvis.project/v2" as const;

/** One portable binary buffer (base64) referenced by wire columns. */
export interface PortableBuffer {
  /** Base64 of an ArrayBuffer (column payload). */
  base64: string;
}

/**
 * Wire frame with buffers inlined for JSON file storage.
 * Same blocks, box and metadata as RPC {@link WireFrame}, but buffers are
 * embedded instead of side-channel BinaryResult parts.
 */
export interface PortableFrame {
  blocks: Record<string, unknown>;
  box?: unknown;
  meta?: WireFrame["meta"];
  metaOrder?: WireFrame["metaOrder"];
  buffers: PortableBuffer[];
}

export interface ProjectDataSourcePayload {
  /** Constructor name used on hydrate (`FileDataSource`, …). */
  typeName?: string;
  filename: string;
  sourceType: "file" | "empty" | "backend";
  contributedBlocks: string[];
  /** Length-1+ trajectory as portable frames (required for memory DS). */
  frames: PortableFrame[];
}

export interface ProjectPipelineEntry {
  id: string;
  /**
   * Registry display name for non-DS modifiers (e.g. "Hide Hydrogens"),
   * or `"DataSource"` for any DataSource subclass.
   */
  type: string;
  enabled: boolean;
  selection_scope_id: string | null;
  source_owner_id: string | null;
  /** Present when type === "DataSource". */
  dataSource?: ProjectDataSourcePayload;
  /**
   * Optional modifier-specific params (v1: empty for most; filled when a
   * modifier exposes a stable `toProjectParams()` later).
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

/**
 * Full project document for local export/import (browser download / IDB).
 */
export interface MolvisProject {
  format: typeof MOLVIS_PROJECT_FORMAT;
  /** Schema bump when fields become required. */
  version: 2;
  createdAt: string;
  /** Human label (download basename stem). */
  title?: string;
  /** Zero-based index on the combined timeline. Defaults to frame 0. */
  frameIndex?: number;
  /** Wrap atoms into the periodic cell after composition. Defaults to off. */
  wrapEnabled?: boolean;
  view: ProjectViewState;
  /** Pipeline in execution order; at least one DataSource entry. */
  pipeline: ProjectPipelineEntry[];
}

/** The original format stored combined representation fields only. */
export interface LegacyMolvisProject
  extends Omit<MolvisProject, "format" | "version" | "view"> {
  format: "molvis.project/v1";
  version: 1;
  view: unknown;
}
export type MolvisProjectDocument = MolvisProject | LegacyMolvisProject;
