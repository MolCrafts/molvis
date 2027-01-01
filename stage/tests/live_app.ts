import { MolvisApp } from "../src/app";
import { commands } from "../src/commands";
import { CommandManager } from "../src/commands/manager";
import { PipelineEvents } from "../src/pipeline";
import {
  MolecularObject,
  type MolecularObjectParts,
} from "../src/scene/molecular_object";
import { SceneSession } from "../src/scene_session";
import { services } from "./scene/scene_fixture";

/**
 * A `MolvisApp` over a NullEngine scene: object, pipeline, session, selection
 * and history are the real ones, only the browser host is absent. Callers
 * mock `dom_helpers`, `ui/manager` and the impostor material.
 */
export function liveApp(parts: MolecularObjectParts = {}): MolvisApp {
  const shared = services();
  const primary = new MolecularObject("primary", "Scene", shared, parts);
  const app: MolvisApp = Object.assign(Object.create(MolvisApp.prototype), {
    primary,
    objects: { objects: [primary] },
    commands,
    events: shared.events,
    settings: shared.settings,
    overlayManager: shared.overlayManager,
    _config: {},
    _styleManager: shared.styleManager,
    _world: Object.assign(shared.world, { sceneIndex: primary.sceneIndex }),
    _currentFrame: 0,
    _activeSelectionId: null,
    _lastSelectionSet: new Map(),
    _writeLiveInFlight: Promise.resolve(),
  });
  const commandManager = new CommandManager(app);
  Object.assign(app, {
    commandManager,
    _sceneSession: new SceneSession({
      artist: primary.artist,
      commandManager,
      pipeline: primary.pipeline,
      system: primary.system,
      isRunning: () => true,
      setFrameIndex() {},
      clearLastRenderedFrame() {},
      renderActiveTrajectoryFrame: async () => {},
      applyPipeline: (options) => app.applyPipeline(options),
      sceneIndex: primary.sceneIndex,
      selectionManager: primary.selection,
      commitSceneBox() {},
      activeSelection: () =>
        primary.pipeline
          .modifiers()
          .find((m) => m.id === app.activeSelectionId),
    }),
  });
  primary.pipeline.on(PipelineEvents.COMPUTED, ({ context }) => {
    Object.assign(app, {
      _lastSelectionSet: new Map(context.outputs.selections),
    });
  });
  return app;
}
