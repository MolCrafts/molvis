/**
 * One molecular object in a project: what {@link captureObject} saves and
 * what {@link prepareObject} / {@link PreparedObject.restoreInto} rebuild.
 * Preparing builds and checks everything that can fail — sources from their
 * frames, modifier types, selections, layers — so a bad file throws before
 * the live scene is touched.
 */

import { Quaternion, Vector3 } from "@babylonjs/core";
import { Frame } from "@molcrafts/molvis-core/molrs";
import { ComputeBondsModifier } from "../modifiers/ComputeBondsModifier";
import { CoordinationPolyhedraModifier } from "../modifiers/CoordinationPolyhedraModifier";
import {
  DataSource,
  FileDataSource,
  MemoryDataSource,
} from "../pipeline/data_source";
import type { Modifier } from "../pipeline/modifier";
import { ModifierRegistry } from "../pipeline/modifier_registry";
import { migrateParams, schemaVersion } from "../pipeline/param_schema";
import { Session } from "../pipeline/session";
import type { MolecularObject } from "../scene/molecular_object";
import { NamedSelections } from "../scene/named_selections";
import { RepresentationLayers } from "../scene/representation_layers";
import { Trajectory } from "../system/trajectory";
import { logger } from "../utils/logger";
import { frameToPortable, portableToFrame } from "./portable_frame";
import {
  contentFor,
  readsReference,
  type SourceContent,
  sourceFromReference,
} from "./source_reference";
import {
  DATA_SOURCE_TYPE,
  type ProjectDataSourcePayload,
  type ProjectObject,
  type ProjectPipelineEntry,
  type ProjectTransform,
} from "./types";

/**
 * `object` as a project stores it: committed pipeline, not edit overlays. A
 * source that can be read again is saved by its reference, with its frames
 * only when `embed`.
 */
export async function captureObject(
  object: MolecularObject,
  embed: boolean,
): Promise<ProjectObject> {
  const pipeline: ProjectPipelineEntry[] = [];
  for (const entry of object.pipeline.getEntries()) {
    if (entry instanceof Session) continue;
    pipeline.push(
      entry instanceof DataSource
        ? await captureSource(entry, embed)
        : captureModifier(entry as Modifier),
    );
  }
  return {
    id: object.id,
    name: object.name,
    visible: object.visible,
    transform: captureTransform(object),
    pipeline,
    selections: object.selections.toSaved(),
    layers: object.layers.list().map(({ id: _, ...layer }) => layer),
    frame: object.system.trajectory.currentIndex,
    wrap: object.pipeline.wrapEnabled,
  };
}

async function captureSource(
  ds: DataSource,
  embed: boolean,
): Promise<ProjectPipelineEntry> {
  const { reference } = ds;
  const frames = [];
  if (embed || reference === null) {
    for (let i = 0; i < ds.frameCount; i++) {
      await ds.preload(i);
      frames.push(frameToPortable(ds.cachedFrame));
    }
  }
  const dataSource: ProjectDataSourcePayload = {
    typeName: ds.constructor.name,
    filename: ds.filename,
    sourceType: ds.sourceType,
    contributedBlocks: [...ds.contributedBlocks],
    frames,
    ...(reference === null ? {} : { reference: { ...reference } }),
  };
  return {
    id: ds.id,
    type: DATA_SOURCE_TYPE,
    enabled: ds.enabled,
    // A source consumes no selection and is owned by nothing; the keys stay
    // so every row has the same shape.
    selection_scope_id: null,
    source_owner_id: null,
    dataSource,
  };
}

function captureModifier(mod: Modifier): ProjectPipelineEntry {
  const params = mod.params();
  return {
    id: mod.id,
    type: mod.typeId,
    version: schemaVersion(mod.schema),
    name: mod.name,
    enabled: mod.enabled,
    selection_scope_id: mod.selectionScopeId,
    source_owner_id: mod.sourceOwnerId,
    ...(mod.highlightColor === null
      ? {}
      : { highlightColor: mod.highlightColor }),
    ...(Object.keys(params).length > 0 ? { params } : {}),
  };
}

function captureTransform(object: MolecularObject): ProjectTransform {
  const { root } = object;
  const q =
    root.rotationQuaternion ?? Quaternion.FromEulerVector(root.rotation);
  return {
    position: [root.position.x, root.position.y, root.position.z],
    rotation: [q.x, q.y, q.z, q.w],
    scaling: [root.scaling.x, root.scaling.y, root.scaling.z],
  };
}

/** A saved object, built and checked, ready to replace a live one's state. */
export interface PreparedObject {
  readonly saved: ProjectObject;
  /** Put the saved state into `object`, whose pipeline is empty. */
  restoreInto(object: MolecularObject): Promise<void>;
}

/**
 * Build and check everything `saved` needs; throws naming what is wrong.
 * `read` holds the content of the sources saved by reference only.
 */
export async function prepareObject(
  saved: ProjectObject,
  read: ReadonlyMap<string, SourceContent>,
): Promise<PreparedObject> {
  const where = `project: object "${saved.id}"`;
  const ids = new Set<string>();
  for (const { id } of saved.pipeline) {
    if (ids.has(id)) throw new Error(`${where}: pipeline id "${id}" repeats`);
    ids.add(id);
  }
  // The saved list, in its order; a modifier type no longer registered is
  // left out (restoreModifier warned).
  const entries: {
    entry: ProjectPipelineEntry;
    built: DataSource | Modifier;
  }[] = [];
  for (const entry of saved.pipeline) {
    const built =
      entry.type === DATA_SOURCE_TYPE
        ? await materializeSource(entry, read)
        : restoreModifier(entry);
    if (built) entries.push({ entry, built });
  }
  const sources = entries
    .map(({ built }) => built)
    .filter((built): built is DataSource => built instanceof DataSource);
  const modifiers = entries.flatMap(({ entry, built }) =>
    built instanceof DataSource ? [] : [{ entry, mod: built }],
  );
  // Dry runs: both validate the whole list and throw on the first problem.
  new NamedSelections().restore(saved.selections);
  const layers = new RepresentationLayers();
  for (const layer of saved.layers) layers.add(layer);
  if (!Number.isInteger(saved.frame) || saved.frame < 0) {
    throw new Error(`${where}: frame must be a non-negative integer`);
  }

  return {
    saved,
    async restoreInto(object: MolecularObject): Promise<void> {
      object.name = saved.name;
      for (const { entry, mod } of modifiers) link(mod, entry);
      // Under their saved ids and in their saved order: a reopened project
      // keeps the handles scripts use, and the order the user chose.
      for (const { entry, built } of entries) {
        object.pipeline.restoreEntry(built, entry.id);
      }
      const playhead = playheadSource(sources);
      if (playhead) await object.system.setTrajectory(playhead.trajectory);
      warnOrphanPolyhedra(modifiers.map(({ mod }) => mod));
      object.selections.restore(saved.selections);
      for (const layer of object.layers.list()) object.layers.remove(layer.id);
      for (const layer of saved.layers) object.layers.add(layer);
      object.pipeline.setWrapEnabled(saved.wrap);
      object.visible = saved.visible;
      applyTransform(object, saved.transform);
      await object.system.seekFrame(saved.frame);
    },
  };
}

/**
 * The source whose trajectory drives the playhead, as loading them did: the
 * first, unless a trajectory file with more frames follows it.
 */
function playheadSource(sources: readonly DataSource[]): DataSource | null {
  let playhead: DataSource | null = null;
  for (const ds of sources) {
    if (
      playhead === null ||
      (ds instanceof FileDataSource && ds.frameCount > playhead.frameCount)
    ) {
      playhead = ds;
    }
  }
  return playhead;
}

/** A restored modifier's links to the entries it reads and belongs to. */
function link(mod: Modifier, entry: ProjectPipelineEntry): void {
  mod.selectionScopeId = entry.selection_scope_id;
  mod.sourceOwnerId = entry.source_owner_id;
}

function applyTransform(
  object: MolecularObject,
  transform: ProjectTransform,
): void {
  const { root } = object;
  root.position = new Vector3(...transform.position);
  root.rotationQuaternion = new Quaternion(...transform.rotation);
  root.scaling = new Vector3(...transform.scaling);
}

/**
 * The modifier a row records: built from its type, its parameters upgraded
 * from the version they were saved at and restored leniently. A type no
 * longer registered (a plugin not loaded, a remote step) is skipped with a
 * warning.
 */
function restoreModifier(entry: ProjectPipelineEntry): Modifier | null {
  const label = entry.name ?? entry.type;
  const registered = ModifierRegistry.byType(entry.type);
  if (!registered) {
    console.warn(
      `[molvis.project] no modifier type "${entry.type}" is registered — skipping "${label}"`,
    );
    return null;
  }
  const mod = registered.factory();
  mod.enabled = entry.enabled;
  if (entry.highlightColor !== undefined) {
    mod.highlightColor = entry.highlightColor;
  }
  if (entry.params) {
    const { params, problems } = migrateParams(
      mod.schema,
      entry.params,
      entry.version ?? 1,
    );
    for (const problem of [...problems, ...mod.restoreParams(params)]) {
      console.warn(
        `[molvis.project] ${label}: kept the default for ${problem}`,
      );
    }
  }
  return mod;
}

/**
 * `Coordination polyhedra` paints what its `Create bonds` producer finds.
 * Projects saved before it became that companion hold a standalone entry
 * (its own cutoff, never saved, so there is nothing to migrate from): it
 * loads without a producer and would draw nothing without a word.
 */
function warnOrphanPolyhedra(loaded: readonly Modifier[]): void {
  for (const mod of loaded) {
    if (mod.typeId !== CoordinationPolyhedraModifier.TYPE) continue;
    const owner = loaded.find((m) => m.id === mod.sourceOwnerId);
    if (owner instanceof ComputeBondsModifier) continue;
    logger.warn(
      `[molvis.project] "${CoordinationPolyhedraModifier.NAME}" (${mod.id}) has no "Create bonds" step and draws nothing: it was saved by an older MolVis. Add "Create bonds" with "Element pairs" and tick polyhedra on a pair (A1 = centre, A2 = ligand), then remove this entry.`,
    );
  }
}

async function materializeSource(
  entry: ProjectPipelineEntry,
  read: ReadonlyMap<string, SourceContent>,
): Promise<DataSource> {
  const payload = entry.dataSource;
  if (payload?.reference && readsReference(payload)) {
    const { reference } = payload;
    return sourceFromReference(payload, reference, contentFor(read, reference));
  }
  if (!payload || payload.frames.length === 0) {
    return new MemoryDataSource(new Frame(), {
      filename: payload?.filename ?? "Empty Scene",
      sourceType: payload?.sourceType ?? "empty",
      contributedBlocks: payload?.contributedBlocks,
    });
  }

  const frames = payload.frames.map((pf, i) =>
    portableToFrame(pf, `project.dataSource[${entry.id}].frames[${i}]`),
  );

  // An embedded copy keeps its reference: saving again stays referenced.
  const reference = payload.reference;
  if (payload.typeName === "FileDataSource" || frames.length > 1) {
    return new FileDataSource(new Trajectory(frames), {
      filename: payload.filename || "trajectory",
      sourceType: payload.sourceType,
      contributedBlocks: payload.contributedBlocks,
      reference,
    });
  }

  return new MemoryDataSource(frames[0], {
    filename: payload.filename || "Scene",
    sourceType: payload.sourceType,
    contributedBlocks: payload.contributedBlocks,
    reference,
  });
}
