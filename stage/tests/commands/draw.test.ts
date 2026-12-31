import { NullEngine, Scene, Vector3 } from "@babylonjs/core";
import { describe, expect, it, rstest } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { Artist } from "../../src/artist";
import { StyleManager } from "../../src/artist/style_manager";
import { CompositeCommand } from "../../src/commands/composite";
import { DrawAtomCommand, DrawBondCommand } from "../../src/commands/draw";
import { CommandManager } from "../../src/commands/manager";
import { EventEmitter, type MolvisEventMap } from "../../src/events";
import { SceneIndex } from "../../src/scene_index";
import { SelectionManager } from "../../src/selection_manager";

// Exercise Artist's actual SceneIndex mutations and mesh uploads without shaders.
rstest.mock("../../src/artist/material_factory", () => ({
  createImpostorMaterial: () => null,
  compileShaderMaterial: async () => {},
}));

describe("Bonded atom edits when mesh upload fails", () => {
  for (const layer of ["atom", "bond"]) {
    for (const action of ["execute", "undo", "redo"] as const) {
      it(`restores the scene and permits retry after a failed ${layer} upload during ${action}`, async () => {
        const engine = new NullEngine();
        const scene = new Scene(engine);
        const index = new SceneIndex();
        const app = {
          world: {
            scene,
            sceneIndex: index,
            selectionManager: new SelectionManager(index),
            renderOnce() {},
          },
          styleManager: new StyleManager(scene),
          events: new EventEmitter<MolvisEventMap>(),
        } as unknown as MolvisApp;
        const artist = new Artist({ app });
        Object.assign(app, { artist });
        const history = new CommandManager(app);
        const start = Vector3.Zero();
        const end = new Vector3(0, 1, 0);
        const other = new Vector3(1, 0, 0);
        try {
          // Leave one bond on the canvas so undo must also upload a buffer.
          await artist.drawAtom(start, { element: "C" });
          await artist.drawAtom(other, { element: "H" });
          await artist.drawBond(start, other, { atomId1: 0, atomId2: 1 });
          const edit = new CompositeCommand(app, [
            new DrawAtomCommand(app, end, { element: "O", atomId: 2 }),
            new DrawBondCommand(app, start, end, { atomId1: 0, atomId2: 2 }),
          ]);
          const snapshot = () => ({
            atoms: [...index.metaRegistry.atoms.getAllIds()],
            bonds: [...index.metaRegistry.bonds.getAllIds()],
            neighbors: index.topology.neighbors(0),
            endpoints: index.topology.endpoints(1),
            dirty: index.hasUnsavedChanges,
            atomSlots: [...index.meshRegistry.getAtomState()!.allLogicalIds()],
            bondSlots: [...index.meshRegistry.getBondState()!.allLogicalIds()],
            undo: history.canUndo(),
            redo: history.canRedo(),
          });
          if (action !== "execute") await history.execute(edit);
          if (action === "redo") await history.undo();
          const before = snapshot();
          const mesh = layer === "atom" ? artist.atomMesh : artist.bondMesh;
          rstest
            .spyOn(mesh, "thinInstanceSetBuffer")
            .mockImplementationOnce(() => {
              throw new Error("upload failed");
            });
          const run = async () =>
            action === "execute" ? history.execute(edit) : history[action]();
          await expect(run()).rejects.toThrow("upload failed");
          expect(snapshot()).toEqual(before);
          await run();
          expect(index.topology.neighbors(0)).toEqual(
            action === "undo" ? [1] : [1, 2],
          );
        } finally {
          artist.dispose();
          scene.dispose();
          engine.dispose();
        }
      });
    }
  }
});
