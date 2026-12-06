/**
 * Every project format MolVis has written, upgraded to the current one and
 * validated whole — before anything in the live scene is replaced.
 */

import { ModifierRegistry } from "../pipeline/modifier_registry";
import {
  DATA_SOURCE_TYPE,
  MOLVIS_PROJECT_FORMAT,
  type MolvisProject,
  type ProjectPipelineEntry,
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
  if (!Array.isArray(document.pipeline)) {
    throw new Error("project: pipeline must be an array");
  }
  const pipeline = document.pipeline.map((entry, index) =>
    version === 3 ? checkEntry(entry, index) : upgradeV2Entry(entry, index),
  );
  return {
    format: MOLVIS_PROJECT_FORMAT,
    version: 3,
    createdAt: String(document.createdAt ?? ""),
    ...(typeof document.title === "string" ? { title: document.title } : {}),
    view: new ProjectView(document.view, version === 1),
    pipeline,
    ...(document.selections === undefined
      ? {}
      : { selections: document.selections as MolvisProject["selections"] }),
  };
}

/** A v3 row, checked: the fields hydrate reads have the types it expects. */
function checkEntry(raw: unknown, index: number): ProjectPipelineEntry {
  const where = `project: pipeline[${index}]`;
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
  if (type === DATA_SOURCE_TYPE && !isRecord(raw.dataSource)) {
    throw new Error(`${where}.dataSource must be an object`);
  }
  return raw as unknown as ProjectPipelineEntry;
}

/**
 * A v1/v2 row: its display name becomes a type, its `highlightColor` leaves
 * the parameters, and its parameters are version 1 — no schema had
 * migrations before v3.
 */
function upgradeV2Entry(raw: unknown, index: number): ProjectPipelineEntry {
  if (!isRecord(raw) || typeof raw.type !== "string") {
    throw new Error(`project: pipeline[${index}].type must be a string`);
  }
  const name = raw.type;
  if (name === "DataSource") {
    return checkEntry({ ...raw, type: DATA_SOURCE_TYPE }, index);
  }
  const type =
    V2_MODIFIER_TYPES[name] ?? (V2_CLUSTER_NAME.test(name) ? "cluster" : name);
  const { highlightColor, ...params } = isRecord(raw.params) ? raw.params : {};
  const saved = raw.params === undefined ? presetParams(name) : params;
  return checkEntry(
    {
      ...raw,
      type,
      version: 1,
      name,
      ...(typeof highlightColor === "string" ? { highlightColor } : {}),
      params: saved,
    },
    index,
  );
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
