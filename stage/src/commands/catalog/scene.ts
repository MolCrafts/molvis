import { Vector3 } from "@babylonjs/core";
import { type Box, Frame } from "@molcrafts/molvis-core/molrs";
import type { MolvisApp } from "../../app";
import type { BackendStateSyncPipelineEntry } from "../../events";
import { loadMeshOverlay } from "../../io";
import { viewAtomCoords } from "../../io/atom_coords";
import {
  type DataSourceOptions,
  FileDataSource,
  MemoryDataSource,
} from "../../pipeline/data_source";
import {
  ParamError,
  type ParamSpec,
  type ParamValues,
} from "../../pipeline/param_schema";
import { Trajectory } from "../../system/trajectory";
import {
  decodeBox,
  decodeFrame,
  decodeNormalizedFrame,
  decodeNormalizedFrames,
  encodeFrame,
} from "../../transport/rpc/serialization";
import { SetAttributeCommand } from "../attributes";
import { DrawAtomCommand, DrawBondCommand } from "../draw";
import { ExportFrameCommand } from "../frame";
import { PlaceMoleculeCommand } from "../place_molecule";
import { BinaryResult, type CommandSpec } from "../registry";
import { SetSceneBoxCommand } from "../scene_box";

/** A wire frame (`{blocks, box?}`), decoded by the command that takes it. */
function wireFrame(label: string, description: string): ParamSpec {
  return {
    kind: "json",
    label,
    description,
    default: null,
    format: "frame",
    required: true,
  };
}

function coordinate(label: string): ParamSpec {
  return { kind: "number", label, default: 0, unit: "Å", required: true };
}

function sceneAtomId(label: string): ParamSpec {
  return {
    kind: "number",
    label,
    description: "Scene atom id, as draw_atom or draw_frame returned it",
    default: 0,
    integer: true,
    min: 0,
    required: true,
  };
}

/** Replace the scene with one empty frame and frame the camera on it. */
async function installEmptyScene(app: MolvisApp): Promise<void> {
  await app.setTrajectory(new Trajectory([new Frame()]), {
    sourceType: "empty",
    filename: "",
  });
  await app.applyPipeline({ fullRebuild: true });
  app.world.fit();
}

/**
 * Geometric centroid of a frame's atoms, so PlaceMoleculeCommand (which
 * centres its template on a target) keeps absolute coordinates.
 */
function moleculeCentroid(frame: Frame): Vector3 {
  const atoms = frame.has("atoms") ? frame.get("atoms") : undefined;
  if (!atoms || atoms.nRows === 0) return Vector3.Zero();
  const coords = viewAtomCoords(atoms);
  if (!coords) return Vector3.Zero();
  const n = atoms.nRows;
  let cx = 0;
  let cy = 0;
  let cz = 0;
  for (let i = 0; i < n; i++) {
    cx += coords.x[i];
    cy += coords.y[i];
    cz += coords.z[i];
  }
  return new Vector3(cx / n, cy / n, cz / n);
}

/**
 * One `scene.set_frame_labels` column: a wire `f64` column, the same shape
 * any Frame column has, so a caller that builds Frames needs no second
 * encoding.
 */
function decodeLabelColumn(
  name: string,
  value: unknown,
  buffers: readonly DataView[],
): Float64Array {
  const column =
    typeof value === "object" && value !== null
      ? (value as Record<string, unknown>)
      : {};
  if (column.dtype !== "f64") {
    throw new ParamError([
      `labels.${name}: must be an f64 column ({dtype: "f64", data}), got dtype ${JSON.stringify(column.dtype)}`,
    ]);
  }
  const frame = decodeFrame(
    { blocks: { labels: { columns: { [name]: column } } } },
    buffers,
    "scene.set_frame_labels",
  );
  try {
    return frame.has("labels")
      ? (frame.get("labels").copy(name) as Float64Array)
      : new Float64Array();
  } finally {
    frame.free?.();
  }
}

const SOURCE_TYPES = ["file", "empty", "backend"] as const;

/** One checked `scene.apply_state` pipeline row as the sync event carries it. */
function stateEntry(
  entry: ParamValues,
  index: number,
): BackendStateSyncPipelineEntry {
  const id = entry.id as string;
  const name = entry.name as string;
  if (id === "" || name === "") {
    throw new ParamError([`pipeline[${index}]: needs a non-empty id and name`]);
  }
  const sourceType = entry.source_type as string | null;
  if (
    sourceType !== null &&
    !(SOURCE_TYPES as readonly string[]).includes(sourceType)
  ) {
    throw new ParamError([
      `pipeline[${index}].source_type: must be one of ${SOURCE_TYPES.join(", ")} or null`,
    ]);
  }
  return {
    id,
    name,
    category: entry.category as string,
    capabilities: entry.capabilities as string[],
    enabled: entry.enabled as boolean,
    selection_scope_id: entry.selection_scope_id as string | null,
    source_owner_id: entry.source_owner_id as string | null,
    kind: (entry.kind as string | null) ?? undefined,
    filename: (entry.filename as string | null) ?? undefined,
    source_type:
      (sourceType as BackendStateSyncPipelineEntry["source_type"]) ?? undefined,
    contributed_blocks: entry.contributed_blocks as string[],
  };
}

const nullableString = (label: string, description?: string): ParamSpec => ({
  kind: "string",
  label,
  description,
  default: null,
  nullable: true,
});

const stringList = (label: string, description: string): ParamSpec => ({
  kind: "list",
  label,
  description,
  default: [],
  item: { kind: "string", label: "Name", default: "" },
});

const STATE_ENTRY: ParamSpec = {
  kind: "record",
  label: "Entry",
  fields: {
    id: { kind: "string", label: "Id", default: "", required: true },
    name: { kind: "string", label: "Name", default: "", required: true },
    category: {
      kind: "string",
      label: "Category",
      default: "",
      required: true,
    },
    capabilities: stringList("Capabilities", "Modifier capability names"),
    enabled: { kind: "boolean", label: "Enabled", default: true },
    selection_scope_id: nullableString("Selection scope"),
    source_owner_id: nullableString("Source owner"),
    kind: nullableString("Kind", "Data source acquisition kind"),
    filename: nullableString("Filename"),
    source_type: nullableString("Source type", "file, empty or backend"),
    contributed_blocks: stringList(
      "Contributed blocks",
      "Blocks a data source contributes",
    ),
  },
};

const SCENE_EDIT_COMMANDS: readonly CommandSpec[] = [
  {
    name: "scene.new_frame",
    title: "New frame",
    description: "Replace the scene with one empty frame unless clear is false",
    params: {
      clear: {
        kind: "boolean",
        label: "Clear",
        description: "False leaves the scene as it is",
        default: true,
      },
    },
    run: async (app, p) => {
      if (p.clear) await installEmptyScene(app);
      return { success: true };
    },
  },
  {
    name: "scene.draw_frame",
    title: "Draw frame",
    description:
      "Place a structure into the edit working tree at its own coordinates; scene.commit writes it",
    params: {
      frame: wireFrame("Frame", "Wire frame; its box becomes the scene cell"),
    },
    run: async (app, p, buffers) => {
      const frame = decodeFrame(p.frame, buffers, "scene.draw_frame frame");
      const nAtoms = frame.has("atoms") ? frame.get("atoms").nRows : 0;
      if (nAtoms === 0) {
        throw new ParamError([
          "frame: has no atoms (nothing to place in the working tree)",
        ]);
      }
      const baseAtomId = app.world.sceneIndex.getNextAtomId();
      await app.commandManager.execute(
        new PlaceMoleculeCommand(app, frame, moleculeCentroid(frame)),
      );
      app.world.renderOnce();
      const atomIds = Array.from({ length: nAtoms }, (_, i) => baseAtomId + i);
      return { success: true, atomIds };
    },
  },
  {
    name: "scene.draw_atom",
    title: "Draw atom",
    description: "Place one atom into the edit working tree",
    params: {
      x: coordinate("X"),
      y: coordinate("Y"),
      z: coordinate("Z"),
      element: {
        kind: "string",
        label: "Element",
        description: "Element symbol",
        default: "",
        required: true,
      },
    },
    run: async (app, p) => {
      const element = p.element as string;
      if (element.trim() === "") {
        throw new ParamError(["element: must not be empty"]);
      }
      const result = await app.commandManager.execute(
        new DrawAtomCommand(
          app,
          new Vector3(p.x as number, p.y as number, p.z as number),
          { element },
        ),
      );
      app.world.renderOnce();
      return { success: true, atomId: result.atomId };
    },
  },
  {
    name: "scene.draw_bond",
    title: "Draw bond",
    description: "Bond two atoms already in the edit working tree",
    params: {
      atomi: sceneAtomId("First atom"),
      atomj: sceneAtomId("Second atom"),
      order: {
        kind: "number",
        label: "Order",
        default: 1,
        integer: true,
        min: 1,
        max: 3,
      },
    },
    run: async (app, p) => {
      const atomi = p.atomi as number;
      const atomj = p.atomj as number;
      const atoms = app.world.sceneIndex.metaRegistry.atoms;
      const meta1 = atoms.getMeta(atomi);
      const meta2 = atoms.getMeta(atomj);
      if (!meta1 || !meta2) {
        throw new ParamError([
          `atomi, atomj: atom ids (${atomi}, ${atomj}) not in the working tree — draw atoms first`,
        ]);
      }
      const at = (m: typeof meta1) =>
        new Vector3(m.position.x, m.position.y, m.position.z);
      const result = await app.commandManager.execute(
        new DrawBondCommand(app, at(meta1), at(meta2), {
          order: p.order as number,
          atomId1: atomi,
          atomId2: atomj,
        }),
      );
      app.world.renderOnce();
      return { success: true, bondId: result.bondId };
    },
  },
  {
    name: "scene.draw_box",
    title: "Draw box",
    description:
      "Make a box the scene's simulation cell, kept by commit and outside the undo history",
    params: {
      box: {
        kind: "json",
        label: "Box",
        description: "Wire box: h, origin, pbc",
        default: null,
        format: "box",
        required: true,
      },
    },
    run: async (app, p, buffers) => {
      const box = decodeBox(p.box, buffers, "scene.draw_box box");
      try {
        await app.commandManager.execute(new SetSceneBoxCommand(app, box));
      } finally {
        box.free();
      }
      app.world.renderOnce();
      return { success: true };
    },
  },
  {
    name: "scene.commit",
    title: "Save scene",
    description: "Write the edit working tree into HEAD",
    params: {},
    shortcut: "Mod+S",
    palette: true,
    // The working tree is what gets saved: a draw_frame stamp has atoms on
    // the canvas while system.frame is still empty.
    available: (app) => app.world.sceneIndex.atomCount > 0,
    run: async (app) => {
      await app.commitScene();
      return { success: true };
    },
  },
  {
    name: "scene.clear",
    title: "Clear scene",
    description: "Replace the scene with one empty frame",
    params: {},
    run: async (app) => {
      await installEmptyScene(app);
      return { success: true };
    },
  },
  {
    name: "scene.export_frame",
    title: "Export frame",
    description:
      "The staged scene as a wire frame, every block and column with it",
    params: {},
    run: (app) => {
      const { frame } = new ExportFrameCommand(app).do();
      try {
        const encoded = encodeFrame(frame, "scene.export_frame");
        return new BinaryResult({ frame: encoded.frame }, encoded.buffers);
      } finally {
        // The command hands over a temporary frame built from the scene.
        frame.free?.();
      }
    },
  },
  {
    name: "scene.set_attribute",
    title: "Set attribute",
    description: "Set one attribute on scene atoms or bonds",
    params: {
      type: {
        kind: "enum",
        label: "Type",
        options: ["atom", "bond"],
        default: "atom",
        required: true,
      },
      ids: {
        kind: "list",
        label: "Ids",
        description: "Scene atom or bond ids",
        default: [],
        required: true,
        item: {
          kind: "number",
          label: "Id",
          default: 0,
          integer: true,
          min: 0,
        },
      },
      key: { kind: "string", label: "Key", default: "", required: true },
      value: {
        kind: "json",
        label: "Value",
        description: "Value every listed id takes",
        default: null,
        required: true,
      },
    },
    run: async (app, p) => {
      await app.commandManager.execute(
        new SetAttributeCommand(app, {
          type: p.type as "atom" | "bond",
          ids: p.ids as number[],
          key: p.key as string,
          value: p.value,
        }),
      );
      return { success: true };
    },
  },
];

const SCENE_TRAJECTORY_COMMANDS: readonly CommandSpec[] = [
  {
    name: "scene.set_trajectory",
    title: "Set trajectory",
    description:
      "Replace the trajectory with these frames, each carrying its own box, and frame the camera",
    params: {
      frames: {
        kind: "list",
        label: "Frames",
        description: "One or more wire frames",
        default: [],
        required: true,
        item: { kind: "json", label: "Frame", default: null, format: "frame" },
      },
    },
    run: async (app, p, buffers) => {
      const raw = p.frames as unknown[];
      if (raw.length === 0) {
        throw new ParamError(["frames: must hold at least one frame"]);
      }
      const frames = decodeNormalizedFrames(
        raw,
        buffers,
        "scene.set_trajectory",
      );
      const boxes: (Box | undefined)[] = frames.map((frame) => frame.box);
      await app.setTrajectory(new Trajectory(frames, boxes), {
        sourceType: "backend",
        filename: app.modifierPipeline.session()?.label,
      });
      await app.applyPipeline({ fullRebuild: true });
      app.world.fit();
      return { success: true, nFrames: frames.length };
    },
  },
  {
    // The streaming ingress: one frame per call (O(N) bytes for a stream,
    // not O(N²)); no forced rebuild, so seekFrame's frameUpdateKind can take
    // the buffer-update path; and no camera fit after the installing frame.
    name: "scene.append_frame",
    title: "Append frame",
    description:
      "Add one frame to the end of the trajectory, following it unless follow is false",
    params: {
      frame: wireFrame("Frame", "Wire frame; its box rides on it"),
      follow: {
        kind: "boolean",
        label: "Follow",
        description: "Seek to the new frame",
        default: true,
      },
      source: nullableString(
        "Source",
        "Id of the trajectory source that grows; null for the primary",
      ),
    },
    run: async (app, p, buffers) => {
      const frame = decodeNormalizedFrame(
        p.frame,
        buffers,
        "scene.append_frame frame",
      );
      if (p.source !== null) {
        const added = app.appendToSource(p.source as string, frame, frame.box);
        if (p.follow && added.onTimeline) await app.seekFrame(added.index);
        return { success: true, index: added.index, nFrames: added.index + 1 };
      }
      const { index, installedScene } = await app.appendFrame(
        frame,
        frame.box,
        {
          sourceType: "backend",
          filename: app.modifierPipeline.session()?.label,
        },
      );
      if (installedScene) {
        // First frame of the stream: nothing on screen, camera never framed.
        await app.applyPipeline({ fullRebuild: true });
        app.world.fit();
      } else if (p.follow) {
        await app.seekFrame(index);
      }
      return { success: true, index, nFrames: app.system.trajectory.length };
    },
  },
  {
    name: "scene.set_frame_labels",
    title: "Set frame labels",
    description:
      "Store per-frame numeric labels, one f64 column per name, as frame metadata",
    params: {
      labels: {
        kind: "json",
        label: "Labels",
        description:
          "Name → wire f64 column, one value per frame; null changes nothing",
        default: null,
      },
    },
    run: (app, p, buffers) => {
      const labels = p.labels;
      const trajectory = app.system.trajectory;
      if (labels === null) {
        app.events.emit("trajectory-change", trajectory);
        return { success: true, nLabels: 0 };
      }
      if (typeof labels !== "object" || Array.isArray(labels)) {
        throw new ParamError(["labels: must be an object of columns or null"]);
      }
      const nFrames = trajectory.indexedLength;
      let nLabels = 0;
      for (const [name, value] of Object.entries(labels)) {
        const column = decodeLabelColumn(name, value, buffers);
        if (nFrames > 0 && column.length !== nFrames) {
          throw new ParamError([
            `labels.${name}: has length ${column.length}, expected ${nFrames}`,
          ]);
        }
        // Frame meta is the single source of truth, kept as float64.
        for (let i = 0; i < column.length; i++) {
          trajectory.get(i)?.setMeta(name, column[i]);
        }
        nLabels++;
      }
      app.events.emit("trajectory-change", trajectory);
      return { success: true, nLabels };
    },
  },
  {
    name: "scene.seek_frame",
    title: "Seek frame",
    description: "Move the playhead to a trajectory frame",
    params: {
      index: {
        kind: "number",
        label: "Index",
        default: 0,
        integer: true,
        min: 0,
        required: true,
      },
    },
    run: async (app, p) => {
      const index = p.index as number;
      const total = app.system.trajectory?.length ?? 0;
      if (index >= total) {
        throw new ParamError([
          `index: ${index} is out of range (${total} frame(s))`,
        ]);
      }
      await app.seekFrame(index);
      return { index: app.currentFrame, total };
    },
  },
  {
    // A controller's snapshot after a fresh WS handshake. It is not applied
    // here: the event lets the page compare it with the local pipeline and
    // auto-apply (local empty) or ask the user.
    name: "scene.apply_state",
    title: "Apply backend state",
    description:
      "Offer a controller's pipeline and frames to the page as a backend-state-sync event",
    params: {
      pipeline: {
        kind: "list",
        label: "Pipeline",
        description: "Pipeline rows as the controller mirrors them",
        default: [],
        item: STATE_ENTRY,
      },
      frames: {
        kind: "json",
        label: "Frames",
        description: "Wire frames, each with its own box, or null for none",
        default: null,
        format: "frame-list",
      },
    },
    run: (app, p, buffers) => {
      const pipeline = (p.pipeline as ParamValues[]).map(stateEntry);
      const raw = p.frames ?? [];
      if (!Array.isArray(raw)) {
        throw new ParamError(["frames: must be a list of frames or null"]);
      }
      const frames = decodeNormalizedFrames(raw, buffers, "scene.apply_state");
      const boxes: (Box | undefined)[] = frames.map((frame) => frame.box);
      app.events.emit("backend-state-sync", { pipeline, frames, boxes });
      return { success: true };
    },
  },
];

const SCENE_SOURCE_COMMANDS: readonly CommandSpec[] = [
  {
    name: "scene.add_data_source",
    title: "Add data source",
    description:
      "Stack a frame onto the scene as another data source, broadcast across the timeline",
    params: {
      frame: wireFrame("Frame", "Wire frame the source holds"),
      filename: nullableString("Filename", "Label; null names it backend"),
      contributed_blocks: stringList(
        "Contributed blocks",
        "Blocks the source contributes; empty for all",
      ),
      group: nullableString(
        "Group",
        "Sources of one group are alternatives: enabling one disables the others, and each can grow by scene.append_frame",
      ),
      enabled: { kind: "boolean", label: "Enabled", default: true },
    },
    run: async (app, p, buffers) => {
      if (p.filename === "") {
        throw new ParamError(["filename: must be non-empty or null"]);
      }
      const frame = decodeFrame(
        p.frame,
        buffers,
        "scene.add_data_source frame",
      );
      const options: DataSourceOptions = {
        sourceType: "backend",
        filename:
          (p.filename as string | null) ??
          app.modifierPipeline.session()?.label,
        contributedBlocks: p.contributed_blocks as string[],
        group: p.group as string | null,
        enabled: p.enabled as boolean,
      };
      const ds =
        p.group === null
          ? new MemoryDataSource(frame, options)
          : new FileDataSource(new Trajectory([frame], [frame.box]), options);
      try {
        await app.addDataSource(ds);
      } catch (error) {
        // The pipeline never took the source, so its frame is still ours.
        ds.dispose();
        throw error;
      }
      return { success: true, id: ds.id };
    },
  },
  {
    name: "scene.add_mesh_overlay",
    title: "Add mesh overlay",
    description: "Show STL bytes sent as buffer 0 as view geometry",
    params: {
      filename: nullableString("Filename", "Label; null names it mesh.stl"),
    },
    run: async (app, p, buffers) => {
      if (p.filename === "") {
        throw new ParamError(["filename: must be non-empty or null"]);
      }
      const view = buffers[0];
      if (!view) {
        throw new ParamError(["buffers: STL bytes are required as buffer 0"]);
      }
      const bytes = new Uint8Array(
        view.buffer,
        view.byteOffset,
        view.byteLength,
      );
      await loadMeshOverlay(
        app,
        bytes,
        (p.filename as string | null) ?? "mesh.stl",
      );
      return { success: true };
    },
  },
  {
    // Cascades through the Draws nested under the source; the system
    // trajectory is re-derived from the sources that remain.
    name: "scene.remove_data_source",
    title: "Remove data source",
    description:
      "Remove a data source and its children; other steps go through pipeline.remove_modifier",
    params: {
      id: { kind: "string", label: "Id", default: "", required: true },
    },
    run: async (app, p) => {
      const id = p.id as string;
      if (!app.modifierPipeline.sources().some((ds) => ds.id === id)) {
        throw new ParamError([`id: no data source '${id}' in the pipeline`]);
      }
      await app.removeDataSource(id);
      return { success: true };
    },
  },
  {
    name: "scene.list_data_sources",
    title: "List data sources",
    description:
      "Every data source with its kind, filename, source type, frame count and contributed blocks",
    params: {},
    run: (app) => ({
      data_sources: app.modifierPipeline.sources().map((ds) => ({
        id: ds.id,
        type_name: ds.constructor.name,
        filename: ds.filename,
        source_type: ds.sourceType,
        frame_count: ds.frameCount,
        contributed_blocks: [...ds.contributedBlocks],
        enabled: ds.enabled,
      })),
    }),
  },
];

export const SCENE_COMMANDS: readonly CommandSpec[] = [
  ...SCENE_EDIT_COMMANDS,
  ...SCENE_TRAJECTORY_COMMANDS,
  ...SCENE_SOURCE_COMMANDS,
];
