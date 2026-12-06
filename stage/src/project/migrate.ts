/**
 * Every project format MolVis has written, upgraded to the current one and
 * validated whole — before anything in the live scene is replaced.
 */

import {
  Representation,
  type RepresentationStyle,
} from "../artist/representation";
import { DEFAULT_MEASURE_FORMAT, Measurements } from "../measure/measurements";
import { ModifierRegistry } from "../pipeline/modifier_registry";
import type { NamedSelection } from "../scene/named_selections";
import { DEFAULT_SETTING, type GridConfig, Settings } from "../settings";
import { checkReference } from "./source_reference";
import {
  DATA_SOURCE_TYPE,
  MOLVIS_PROJECT_FORMAT,
  type MolvisProject,
  type ProjectLayer,
  type ProjectObject,
  type ProjectOverlay,
  type ProjectPipelineEntry,
  type ProjectTransform,
} from "./types";
import { ProjectView } from "./view";

/**
 * The display names v1/v2 files recorded, with the type each names. Frozen:
 * a later rename changes the registry, never this table, so those files keep
 * loading.
 */
const V2_MODIFIER_TYPES: Readonly<Record<string, string>> = {
  "Expression Select": "expression-select",
  "Clear Selection": "clear-selection",
  "Invert Selection": "invert-selection",
  "Select Type": "select-type",
  "Expand Selection": "expand-selection",
  "Select from mask": "select-mask",
  "Select overlapping": "select-overlapping",
  "Hide Selection": "hide-selection",
  Slice: "slice",
  "Affine transformation": "affine-transformation",
  Replicate: "replicate",
  Boundary: "boundary",
  "Unwrap trajectories": "unwrap-trajectories",
  "Smooth trajectory": "smooth-trajectory",
  "Compute property": "compute-property",
  "Freeze property": "freeze-property",
  "Edit types": "edit-types",
  "Delete Selected": "delete-selected",
  "Hide Hydrogens": "hide-hydrogens",
  "Color by Property": "color-by-property",
  "Color by Type": "color-by-type",
  "Assign Color": "assign-color",
  "Steinhardt order": "steinhardt-order",
  "Solid-liquid": "solid-liquid",
  "Displacement vectors": "displacement-vectors",
  "Center of mass": "center-of-mass",
  "Radius of gyration": "radius-of-gyration",
  "Create bonds": "create-bonds",
  Bonds: "bonds",
  "Simulation cell": "simulation-cell",
  "Vector field": "vector-field",
  "Molecular surface": "molecular-surface",
  "Gaussian density surface": "molecular-surface",
  "Construct surface mesh": "molecular-surface",
  "Coordination polyhedra": "coordination-polyhedra",
  "Generate trajectory lines": "trajectory-lines",
  "Camera track": "camera-track",
  "Atom Colors": "atom-colors",
  Particles: "particles",
  Cartoon: "cartoon",
  Isosurface: "isosurface",
  "Create isosurface": "isosurface",
  Mesh: "mesh",
  "Volume cloud": "volume-cloud",
  "Draw surface": "draw-surface",
  Transparent: "transparent",
  "Bond Column Remap": "bond-column-remap",
};

/** `Cluster 2`: the cluster modifier's name carried its slot. */
const V2_CLUSTER_NAME = /^Cluster \d+$/;

/**
 * `document` as a current {@link MolvisProject}: v1 and v2 files upgraded,
 * every field the loader relies on checked. Throws naming the first field
 * that is wrong; changes nothing.
 */
export function upgradeProject(document: unknown): MolvisProject {
  if (!isRecord(document)) throw new Error("project: not a JSON object");
  const { format, version } = document;
  const known =
    (format === MOLVIS_PROJECT_FORMAT && version === 3) ||
    (format === "molvis.project/v2" && version === 2) ||
    (format === "molvis.project/v1" && version === 1);
  if (!known) {
    throw new Error(
      `project: unsupported format ${JSON.stringify(format)} version ${JSON.stringify(version)}`,
    );
  }
  const head = {
    format: MOLVIS_PROJECT_FORMAT,
    version: 3 as const,
    createdAt: String(document.createdAt ?? ""),
    ...(typeof document.title === "string" ? { title: document.title } : {}),
    view: new ProjectView(document.view, version === 1),
  };
  if (version !== 3) {
    // One object, the primary; settings a v2 file did not keep start at
    // their defaults.
    if (!Array.isArray(document.pipeline)) {
      throw new Error("project: pipeline must be an array");
    }
    return {
      ...head,
      settings: { grid: DEFAULT_SETTING.grid },
      objects: [
        checkObject(
          {
            id: "primary",
            name: "Molecule",
            visible: true,
            transform: IDENTITY,
            pipeline: document.pipeline.map(upgradeV2Entry),
            selections: document.selections ?? [],
            layers: [],
            frame: 0,
            wrap: false,
          },
          0,
        ),
      ],
      overlays: [],
      measurements: { format: DEFAULT_MEASURE_FORMAT, items: [] },
      plugins: {},
    };
  }
  if (!isRecord(document.settings)) {
    throw new Error("project: settings must be an object");
  }
  if (!Array.isArray(document.objects) || document.objects.length === 0) {
    throw new Error("project: objects must be a non-empty array");
  }
  const objects = document.objects.map(checkObject);
  if (new Set(objects.map((o) => o.id)).size !== objects.length) {
    throw new Error("project: object ids must be distinct");
  }
  if (!Array.isArray(document.overlays)) {
    throw new Error("project: overlays must be an array");
  }
  if (!isRecord(document.plugins)) {
    throw new Error("project: plugins must be an object");
  }
  return {
    ...head,
    settings: {
      grid: Settings.resolveGrid(
        (document.settings.grid ?? {}) as Partial<GridConfig>,
      ),
    },
    objects,
    overlays: document.overlays.map(checkOverlay),
    measurements: Measurements.check(
      document.measurements,
      "project: measurements",
    ),
    plugins: document.plugins,
  };
}

function checkOverlay(raw: unknown, index: number): ProjectOverlay {
  const where = `project: overlays[${index}]`;
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  if (typeof raw.type !== "string" || raw.type === "") {
    throw new Error(`${where}.type must be a non-empty string`);
  }
  if (!isRecord(raw.props)) throw new Error(`${where}.props must be an object`);
  if (typeof raw.visible !== "boolean") {
    throw new Error(`${where}.visible must be a boolean`);
  }
  return { type: raw.type, props: raw.props, visible: raw.visible };
}

const IDENTITY: ProjectTransform = {
  position: [0, 0, 0],
  rotation: [0, 0, 0, 1],
  scaling: [1, 1, 1],
};

/** An object, checked; its rows checked by {@link checkEntry}. */
function checkObject(raw: unknown, index: number): ProjectObject {
  const where = `project: objects[${index}]`;
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  const { id, name, visible, transform, pipeline, selections, layers } = raw;
  if (typeof id !== "string" || id === "") {
    throw new Error(`${where}.id must be a non-empty string`);
  }
  if (typeof name !== "string")
    throw new Error(`${where}.name must be a string`);
  if (typeof visible !== "boolean") {
    throw new Error(`${where}.visible must be a boolean`);
  }
  if (!Array.isArray(pipeline)) {
    throw new Error(`${where}.pipeline must be an array`);
  }
  if (!Array.isArray(selections)) {
    throw new Error(`${where}.selections must be an array`);
  }
  if (!Array.isArray(layers))
    throw new Error(`${where}.layers must be an array`);
  if (typeof raw.wrap !== "boolean") {
    throw new Error(`${where}.wrap must be a boolean`);
  }
  if (!(Number.isInteger(raw.frame) && (raw.frame as number) >= 0)) {
    throw new Error(`${where}.frame must be a non-negative integer`);
  }
  return {
    id,
    name,
    visible,
    transform: checkTransform(transform, `${where}.transform`),
    pipeline: pipeline.map((entry, i) =>
      checkEntry(entry, `${where}.pipeline[${i}]`),
    ),
    selections: selections as NamedSelection[],
    layers: layers.map((layer, i) =>
      checkLayer(layer, `${where}.layers[${i}]`),
    ),
    frame: raw.frame as number,
    wrap: raw.wrap,
  };
}

function checkTransform(raw: unknown, where: string): ProjectTransform {
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  const vector = (key: string, length: number): number[] => {
    const value = raw[key];
    if (
      !Array.isArray(value) ||
      value.length !== length ||
      !value.every((x) => typeof x === "number" && Number.isFinite(x))
    ) {
      throw new Error(`${where}.${key} must be ${length} finite numbers`);
    }
    return [...value];
  };
  return {
    position: vector("position", 3) as ProjectTransform["position"],
    rotation: vector("rotation", 4) as ProjectTransform["rotation"],
    scaling: vector("scaling", 3) as ProjectTransform["scaling"],
  };
}

function checkLayer(raw: unknown, where: string): ProjectLayer {
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  const { name, selection, representation, style, visible } = raw;
  if (typeof name !== "string")
    throw new Error(`${where}.name must be a string`);
  if (selection !== null && typeof selection !== "string") {
    throw new Error(`${where}.selection must be a string or null`);
  }
  if (typeof visible !== "boolean") {
    throw new Error(`${where}.visible must be a boolean`);
  }
  if (!isRecord(style)) throw new Error(`${where}.style must be an object`);
  if (
    style.color !== undefined &&
    !(typeof style.color === "string" && /^#[0-9a-fA-F]{6}$/.test(style.color))
  ) {
    throw new Error(`${where}.style.color must be #rrggbb`);
  }
  if (
    style.opacity !== undefined &&
    !(
      typeof style.opacity === "number" &&
      style.opacity >= 0.02 &&
      style.opacity <= 1
    )
  ) {
    throw new Error(`${where}.style.opacity must be in [0.02, 1]`);
  }
  return {
    name,
    selection,
    representation: new Representation(representation as RepresentationStyle),
    style: { ...style },
    visible,
  };
}

/** A v3 row, checked: the fields hydrate reads have the types it expects. */
function checkEntry(raw: unknown, where: string): ProjectPipelineEntry {
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  const { id, type, version, name, enabled, highlightColor, params } = raw;
  if (typeof id !== "string" || id === "") {
    throw new Error(`${where}.id must be a non-empty string`);
  }
  if (typeof type !== "string" || type === "") {
    throw new Error(`${where}.type must be a non-empty string`);
  }
  if (
    version !== undefined &&
    !(typeof version === "number" && Number.isInteger(version) && version >= 1)
  ) {
    throw new Error(`${where}.version must be an integer ≥ 1`);
  }
  if (name !== undefined && typeof name !== "string") {
    throw new Error(`${where}.name must be a string`);
  }
  if (typeof enabled !== "boolean") {
    throw new Error(`${where}.enabled must be a boolean`);
  }
  for (const key of ["selection_scope_id", "source_owner_id"] as const) {
    if (raw[key] !== null && typeof raw[key] !== "string") {
      throw new Error(`${where}.${key} must be a string or null`);
    }
  }
  if (
    highlightColor !== undefined &&
    !(
      typeof highlightColor === "string" &&
      /^#[0-9a-fA-F]{6}$/.test(highlightColor)
    )
  ) {
    throw new Error(`${where}.highlightColor must be #rrggbb`);
  }
  if (params !== undefined && !isRecord(params)) {
    throw new Error(`${where}.params must be an object`);
  }
  if (type === DATA_SOURCE_TYPE) {
    if (!isRecord(raw.dataSource)) {
      throw new Error(`${where}.dataSource must be an object`);
    }
    if (raw.dataSource.reference !== undefined) {
      checkReference(raw.dataSource.reference, `${where}.dataSource.reference`);
    }
  }
  return raw as unknown as ProjectPipelineEntry;
}

/**
 * A v1/v2 row: its display name becomes a type, its `highlightColor` leaves
 * the parameters, and its parameters are version 1 — no schema had
 * migrations before v3.
 */
function upgradeV2Entry(raw: unknown, index: number): unknown {
  if (!isRecord(raw) || typeof raw.type !== "string") {
    throw new Error(`project: pipeline[${index}].type must be a string`);
  }
  const name = raw.type;
  if (name === "DataSource") return { ...raw, type: DATA_SOURCE_TYPE };
  const type =
    V2_MODIFIER_TYPES[name] ?? (V2_CLUSTER_NAME.test(name) ? "cluster" : name);
  const { highlightColor, ...params } = isRecord(raw.params) ? raw.params : {};
  const saved = raw.params === undefined ? presetParams(name) : params;
  return {
    ...raw,
    type,
    version: 1,
    name,
    ...(typeof highlightColor === "string" ? { highlightColor } : {}),
    params: saved,
  };
}

/**
 * The parameters a legacy name stood for, for a row saved before rows kept
 * their parameters: `Construct surface mesh` is a Gaussian surface on a
 * denser grid, not the default Molecular surface.
 */
function presetParams(name: string): Record<string, unknown> | undefined {
  const entry = ModifierRegistry.byName(name);
  return entry?.legacy ? entry.factory().params() : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
