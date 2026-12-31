/**
 * A project document checked whole as the current format — before anything
 * in the live scene is replaced. A file another format wrote is refused.
 */

import {
  Representation,
  type RepresentationStyle,
} from "../artist/representation";
import { Measurements } from "../measure/measurements";
import type { NamedSelection } from "../scene/named_selections";
import { type GridConfig, Settings } from "../settings";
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
 * `document` as a {@link MolvisProject}: every field the loader relies on
 * checked. Throws naming the first field that is wrong — or the format, for
 * a file this MolVis does not write; changes nothing.
 */
export function checkProject(document: unknown): MolvisProject {
  if (!isRecord(document)) throw new Error("project: not a JSON object");
  const { format, version } = document;
  if (format !== MOLVIS_PROJECT_FORMAT || version !== 3) {
    throw new Error(
      `project: unsupported format ${JSON.stringify(format)} version ${JSON.stringify(version)}; this MolVis reads ${MOLVIS_PROJECT_FORMAT} version 3`,
    );
  }
  const head = {
    format: MOLVIS_PROJECT_FORMAT,
    version: 3 as const,
    createdAt: String(document.createdAt ?? ""),
    ...(typeof document.title === "string" ? { title: document.title } : {}),
    view: new ProjectView(document.view),
  };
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

/** A row, checked: the fields hydrate reads have the types it expects. */
function checkEntry(raw: unknown, where: string): ProjectPipelineEntry {
  if (!isRecord(raw)) throw new Error(`${where} must be an object`);
  const { id, type, name, enabled, highlightColor, params } = raw;
  if (typeof id !== "string" || id === "") {
    throw new Error(`${where}.id must be a non-empty string`);
  }
  if (typeof type !== "string" || type === "") {
    throw new Error(`${where}.type must be a non-empty string`);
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
