import { Matrix, Vector3 } from "@babylonjs/core";
import {
  CAMERA_PROJECTIONS,
  CameraPoseError,
  fitCameraView,
  isCameraProjection,
  lookAtCamera,
  readCameraPose,
  resetCameraView,
  setCameraPose,
  setCameraProjection,
} from "../../camera/control";
import { AXIS_VIEWS, type FitView } from "../../camera/fit";
import { CameraTrackModifier } from "../../modifiers/CameraTrackModifier";
import { ParamError, type ParamSpec } from "../../pipeline/param_schema";
import { CameraAnimateCommand } from "../camera";
import type { CommandSpec } from "../registry";
import { serializeEntry } from "./entries";

type Vec3 = [number, number, number];

function vector(label: string, description: string): ParamSpec {
  return {
    kind: "list",
    label,
    description,
    default: [],
    item: { kind: "number", label: "Component", default: 0 },
  };
}

/** A three-component list, or `undefined` when left empty. */
function vec3(value: unknown, name: string): Vec3 | undefined {
  const list = value as number[];
  if (list.length === 0) return undefined;
  if (list.length !== 3) {
    throw new ParamError([`${name}: must hold three numbers`]);
  }
  return [list[0], list[1], list[2]];
}

/** Report a pose the camera cannot take as the caller's parameters. */
function posed<T>(move: () => T): T {
  try {
    return move();
  } catch (error) {
    if (!(error instanceof CameraPoseError)) throw error;
    throw new ParamError([error.message]);
  }
}

const FIT_VIEWS = ["iso", "auto", "current", ...Object.keys(AXIS_VIEWS)];

export const CAMERA_COMMANDS: readonly CommandSpec[] = [
  {
    name: "camera.get_pose",
    title: "Camera pose",
    description: "The orbit camera's alpha, beta, radius and target",
    params: {},
    run: (app) => readCameraPose(app.world.camera),
  },
  {
    name: "camera.set_pose",
    title: "Set camera pose",
    description:
      "Move the orbit camera; fields left out keep their value (one is needed)",
    params: {
      alpha: {
        kind: "number",
        label: "Alpha",
        description: "Azimuth, radians",
        default: null,
        nullable: true,
      },
      beta: {
        kind: "number",
        label: "Beta",
        description: "Polar angle, radians",
        default: null,
        nullable: true,
      },
      radius: {
        kind: "number",
        label: "Radius",
        description: "Distance to the target, Å",
        default: null,
        nullable: true,
        min: 0,
        minExclusive: true,
      },
      target: vector("Target", "Point the camera orbits, Å; empty keeps it"),
    },
    run: (app, p) => {
      const target = vec3(p.target, "target");
      const [alpha, beta, radius] = [p.alpha, p.beta, p.radius].map(
        (v) => (v as number | null) ?? undefined,
      );
      if (
        alpha === undefined &&
        beta === undefined &&
        radius === undefined &&
        target === undefined
      ) {
        throw new ParamError([
          "camera.set_pose needs at least one of alpha, beta, radius, target",
        ]);
      }
      const pose = posed(() =>
        setCameraPose(app.world.camera, { alpha, beta, radius, target }),
      );
      app.world.renderOnce();
      return { pose };
    },
  },
  {
    name: "camera.look_at",
    title: "Look at",
    description: "Place the camera at a position, looking at a target",
    params: {
      position: { ...vector("Position", "Camera position, Å"), required: true },
      target: { ...vector("Target", "Point looked at, Å"), required: true },
      up: vector("Up", "Up direction; empty keeps the current one"),
    },
    run: (app, p) => {
      const position = vec3(p.position, "position");
      const target = vec3(p.target, "target");
      if (!position || !target) {
        throw new ParamError(["position and target: must hold three numbers"]);
      }
      const up = vec3(p.up, "up");
      const pose = posed(() =>
        lookAtCamera(app.world.camera, { position, target, up }),
      );
      app.world.renderOnce();
      return { pose };
    },
  },
  {
    name: "camera.fit",
    title: "Fit view",
    description:
      "Frame the scene: iso, auto, current, or looking along an axis (+x … -z)",
    palette: true,
    params: {
      view: {
        kind: "enum",
        label: "View",
        options: FIT_VIEWS,
        default: "iso",
      },
    },
    run: (app, p) => {
      const pose = fitCameraView(app, p.view as FitView);
      app.world.renderOnce();
      return { pose };
    },
  },
  {
    name: "camera.set_projection",
    title: "Set projection",
    description: "Perspective or orthographic; answers with the unchanged pose",
    params: {
      projection: {
        kind: "string",
        label: "Projection",
        description: `${CAMERA_PROJECTIONS.join(" or ")}, any letter case`,
        default: CAMERA_PROJECTIONS[0],
        required: true,
      },
    },
    run: (app, p) => {
      const projection = (p.projection as string).trim().toLowerCase();
      if (!isCameraProjection(projection)) {
        throw new ParamError([
          `projection: must be one of ${CAMERA_PROJECTIONS.join(", ")}, got ${JSON.stringify(p.projection)}`,
        ]);
      }
      setCameraProjection(app, projection);
      return { projection, pose: readCameraPose(app.world.camera) };
    },
  },
  {
    name: "camera.project",
    title: "Project atoms",
    description:
      "Where atoms appear: [x, y, depth] per atom in canvas CSS pixels, with the canvas size",
    params: {
      indices: {
        kind: "list",
        label: "Atoms",
        description: "Atom ids",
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
    },
    run: (app, p) => {
      const camera = app.world.camera;
      const canvas = app.world.scene.getEngine().getRenderingCanvas();
      if (!canvas) throw new Error("camera.project: no rendering canvas");
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const transform = camera
        .getViewMatrix(true)
        .multiply(camera.getProjectionMatrix(true));
      const viewport = camera.viewport.toGlobal(width, height);
      const atoms = app.world.sceneIndex.metaRegistry.atoms;
      const points = (p.indices as number[]).map((i) => {
        const meta = atoms.getMeta(i);
        if (!meta) throw new ParamError([`indices: no atom with id ${i}`]);
        const at = Vector3.Project(
          new Vector3(meta.position.x, meta.position.y, meta.position.z),
          Matrix.IdentityReadOnly,
          transform,
          viewport,
        );
        return [at.x, at.y, at.z];
      });
      return { points, width, height };
    },
  },
  {
    name: "camera.reset",
    title: "Reset camera",
    description: "Back to the default view of the scene",
    palette: true,
    params: {},
    run: (app) => {
      const pose = resetCameraView(app);
      app.world.renderOnce();
      return { pose };
    },
  },
  {
    name: "camera.track",
    title: "Camera track",
    description:
      "Fly the camera through key poses as a pipeline step, replacing any running track",
    params: {
      keys: {
        kind: "list",
        label: "Keys",
        description: "Two or more poses",
        default: [],
        required: true,
        item: {
          kind: "record",
          label: "Key",
          fields: {
            position: { ...vector("Position", "Camera position, Å") },
            target: { ...vector("Target", "Point looked at, Å") },
            up: vector("Up", "Up direction; empty for +y"),
          },
        },
      },
      duration: {
        kind: "number",
        label: "Duration",
        default: 12,
        min: 0,
        minExclusive: true,
        unit: "s",
      },
      loop: { kind: "boolean", label: "Loop", default: true },
      rate: {
        kind: "number",
        label: "Rate",
        default: 1,
        min: 0,
        minExclusive: true,
      },
    },
    run: async (app, p) => {
      const raw = p.keys as Record<string, unknown>[];
      if (raw.length < 2) {
        throw new ParamError(["keys: at least two poses are needed"]);
      }
      const keys = raw.map((k, i) => {
        const position = vec3(k.position, `keys[${i}].position`);
        const target = vec3(k.target, `keys[${i}].target`);
        if (!position || !target) {
          throw new ParamError([
            `keys[${i}]: needs position and target of three numbers`,
          ]);
        }
        return { position, target, up: vec3(k.up, `keys[${i}].up`) };
      });
      // One live camera-track step at a time: remove previous instances.
      const pipeline = app.modifierPipeline;
      for (const m of [...pipeline.modifiers()]) {
        if (m instanceof CameraTrackModifier) pipeline.removeEntry(m.id);
      }
      const mod = new CameraTrackModifier(
        `camera-track-${Date.now().toString(36)}`,
      );
      mod.setSpec({
        keys,
        duration: p.duration as number,
        loop: p.loop as boolean,
        rate: p.rate as number,
      });
      pipeline.addModifier(mod);
      await app.applyPipeline({ fullRebuild: false });
      return {
        id: mod.id,
        modifier: serializeEntry(mod),
        playing: mod.isPlaying,
      };
    },
  },
  {
    name: "camera.stop_track",
    title: "Stop camera track",
    description: "Remove every camera-track step",
    palette: true,
    params: {},
    run: async (app) => {
      const pipeline = app.modifierPipeline;
      const removed: string[] = [];
      for (const m of [...pipeline.modifiers()]) {
        if (m instanceof CameraTrackModifier) {
          pipeline.removeEntry(m.id);
          removed.push(m.id);
        }
      }
      if (removed.length > 0) await app.applyPipeline({ fullRebuild: false });
      return { removed_ids: removed };
    },
  },
  {
    name: "camera.animate",
    title: "Turntable preview",
    description: "Orbit the scene in real time through the animation camera",
    params: {
      duration: {
        kind: "number",
        label: "Duration",
        default: 8,
        min: 0,
        minExclusive: true,
        unit: "s",
      },
      revolutions: { kind: "number", label: "Turns", default: 1 },
      polarAngle: {
        kind: "number",
        label: "Polar angle",
        description: "From +Z, radians",
        default: Math.PI / 3,
      },
    },
    run: (app, p) =>
      new CameraAnimateCommand(app, {
        duration: p.duration as number,
        revolutions: p.revolutions as number,
        polarAngle: p.polarAngle as number,
      }).do(),
  },
];
