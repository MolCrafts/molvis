import { Vector3 } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { SPACEFILL } from "../../src/artist/representation";
import { FileDataSource } from "../../src/pipeline/data_source";
import { hydrateProject } from "../../src/project/hydrate";
import { serializeProject } from "../../src/project/serialize";
import { Trajectory } from "../../src/system/trajectory";
import { addArgon, fakeApp, v3Project } from "./project_fixture";

function chainAt(x: number): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", ["C", "O"]);
  atoms.set("x", Float64Array.of(x, x + 1.2));
  atoms.set("y", new Float64Array(2));
  atoms.set("z", new Float64Array(2));
  frame.set("atoms", atoms);
  return frame;
}

/** Saved, written out as JSON and read back, as a file would be. */
async function roundTrip(app: Parameters<typeof serializeProject>[0]) {
  return JSON.parse(JSON.stringify(await serializeProject(app)));
}

describe("project objects", () => {
  it("restores a second object with its data, look and placement", async () => {
    const { app } = fakeApp();
    addArgon(app);
    const ligand = app.objects.create("Ligand");
    await ligand.addSource(
      new FileDataSource(new Trajectory([chainAt(0), chainAt(1)]), {
        filename: "lig.xyz",
      }),
    );
    ligand.layers.add({
      name: "Big",
      selection: "element O",
      representation: SPACEFILL,
      style: { color: "#ff0000", opacity: 0.5 },
    });
    ligand.selections.create("oxygen", {
      kind: "expression",
      expression: "element O",
    });
    ligand.visible = false;
    ligand.root.position = new Vector3(1, 2, 3);
    ligand.pipeline.setWrapEnabled(true);
    await ligand.system.seekFrame(1);
    const project = await roundTrip(app);

    const { app: loaded } = fakeApp();
    await hydrateProject(loaded, project);
    const objects = loaded.objects.objects;
    expect(objects.map((o) => o.name)).toEqual(["Molecule", "Ligand"]);
    const restored = objects[1];
    expect(restored.pipeline.sources()[0].filename).toBe("lig.xyz");
    expect(restored.system.trajectory.currentIndex).toBe(1);
    expect(restored.visible).toBe(false);
    expect(restored.pipeline.wrapEnabled).toBe(true);
    expect(restored.root.position.asArray()).toEqual([1, 2, 3]);
    expect(restored.layers.list()).toMatchObject([
      {
        name: "Big",
        selection: "element O",
        representation: { id: SPACEFILL.id },
        style: { color: "#ff0000", opacity: 0.5 },
        visible: true,
      },
    ]);
    expect(restored.selections.list().map((s) => s.name)).toEqual(["oxygen"]);
    // The saved pipeline already holds the draws auto-attach made: none twice.
    const types = restored.pipeline.modifiers().map((m) => m.typeId);
    expect(new Set(types).size).toBe(types.length);
  });

  it("restores the primary's playhead and wrap", async () => {
    const { app } = fakeApp();
    app.modifierPipeline.addSource(
      new FileDataSource(new Trajectory([chainAt(0), chainAt(1), chainAt(2)]), {
        filename: "traj.xyz",
      }),
    );
    await app.system.setTrajectory(
      app.modifierPipeline.sources()[0].trajectory,
    );
    await app.system.seekFrame(2);
    app.modifierPipeline.setWrapEnabled(true);
    const project = await roundTrip(app);
    expect(project.objects[0]).toMatchObject({ frame: 2, wrap: true });

    const { app: loaded } = fakeApp();
    await hydrateProject(loaded, project);
    expect(loaded.system.trajectory.currentIndex).toBe(2);
    expect(loaded.modifierPipeline.wrapEnabled).toBe(true);
  });

  it("restores the grid", async () => {
    const { app, values } = fakeApp();
    addArgon(app);
    values.grid = { ...values.grid, enabled: true, opacity: 0.25 };
    const project = await roundTrip(app);
    const { app: loaded, values: after } = fakeApp();
    await hydrateProject(loaded, project);
    expect(after.grid).toMatchObject({ enabled: true, opacity: 0.25 });
  });

  it("drops the objects the scene held before", async () => {
    const { app } = fakeApp();
    app.objects.create("Stale");
    await hydrateProject(app, v3Project());
    expect(app.objects.objects.map((o) => o.name)).toEqual(["Molecule"]);
  });

  it("refuses a layer whose selection does not parse, changing nothing", async () => {
    const { app } = fakeApp();
    const stale = app.objects.create("Stale");
    const project = v3Project([], {
      layers: [
        {
          name: "Broken",
          selection: "element (",
          representation: SPACEFILL,
          style: {},
          visible: true,
        },
      ],
    });
    await expect(hydrateProject(app, project)).rejects.toThrow();
    expect(app.objects.get(stale.id)).toBe(stale);
  });

  it("names the field of a malformed object", async () => {
    const { app } = fakeApp();
    await expect(
      hydrateProject(app, v3Project([], { frame: -1 })),
    ).rejects.toThrow(/objects\[0\]\.frame/);
    await expect(
      hydrateProject(app, v3Project([], { transform: { position: [0] } })),
    ).rejects.toThrow(/objects\[0\]\.transform\.position/);
  });
});
