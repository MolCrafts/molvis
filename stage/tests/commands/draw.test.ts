import { Vector3 } from "@babylonjs/core";
import { describe, expect, it, rstest } from "@rstest/core";
import { CompositeCommand } from "../../src/commands/composite";
import { DrawAtomCommand, DrawBondCommand } from "../../src/commands/draw";
import { liveApp } from "../live_app";

rstest.mock("../../src/dom_helpers", () => ({}));
rstest.mock("../../src/ui/manager", () => ({}));
// Exercise Artist's actual SceneIndex mutations and mesh uploads without shaders.
rstest.mock("../../src/artist/material_factory", () => ({
  createImpostorMaterial: () => null,
  compileShaderMaterial: async () => {},
}));

describe("Bonded atom edits when mesh upload fails", () => {
  for (const layer of ["atom", "bond"]) {
    for (const action of ["execute", "undo", "redo"] as const) {
      it(`restores the scene and permits retry after a failed ${layer} upload during ${action}`, async () => {
        const app = liveApp();
        const { artist, sceneIndex: index } = app.primary;
        const history = app.commandManager;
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
            neighbors: [...index.topology.neighbors(0)],
            endpoints: [...(index.topology.endpoints(1) ?? [])],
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
          // The first upload of either kind fails, every later one goes through.
          let failing = true;
          const failOnce = () => {
            if (!failing) return;
            failing = false;
            throw new Error("upload failed");
          };
          const { thinInstanceSetBuffer, thinInstancePartialBufferUpdate } =
            mesh;
          mesh.thinInstanceSetBuffer = (kind: string, ...rest: unknown[]) => {
            failOnce();
            Reflect.apply(thinInstanceSetBuffer, mesh, [kind, ...rest]);
          };
          mesh.thinInstancePartialBufferUpdate = (...args) => {
            failOnce();
            thinInstancePartialBufferUpdate.apply(mesh, args);
          };
          const run = async () =>
            action === "execute" ? history.execute(edit) : history[action]();
          await expect(run()).rejects.toThrow("upload failed");
          expect(snapshot()).toEqual(before);
          await run();
          expect([...index.topology.neighbors(0)]).toEqual(
            action === "undo" ? [1] : [1, 2],
          );
        } finally {
          artist.dispose();
          app.scene.getEngine().dispose();
        }
      });
    }
  }
});
