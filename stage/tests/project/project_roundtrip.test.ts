/**
 * A session saved, opened and saved again is the same document: whatever
 * the first save recorded, the load restored. (Pixel identity of the
 * reopened canvas is checked in a browser; this is its state-level half.)
 */
import { Vector3 } from "@babylonjs/core";
import { afterEach, describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { SPACEFILL } from "../../src/artist/representation";
import { MarkAtomCommand } from "../../src/commands/mark_atom";
import { AddOverlayCommand } from "../../src/commands/overlays";
import { FileDataSource } from "../../src/pipeline/data_source";
import { ModifierRegistry } from "../../src/pipeline/modifier_registry";
import { hydrateProject } from "../../src/project/hydrate";
import { registerProjectState } from "../../src/project/plugin_state";
import { serializeProject } from "../../src/project/serialize";
import { Trajectory } from "../../src/system/trajectory";
import { fakeApp, v3Project } from "./project_fixture";

function waterAt(shift: number): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", ["O", "H", "H"]);
  atoms.set("x", Float64Array.of(shift, shift + 0.96, shift - 0.24));
  atoms.set("y", Float64Array.of(0, 0, 0.93));
  atoms.set("z", new Float64Array(3));
  frame.set("atoms", atoms);
  return frame;
}

const disposers: (() => void)[] = [];
afterEach(() => {
  for (const dispose of disposers.splice(0)) dispose();
});

/** Saved, written out as JSON and read back, without its timestamp. */
async function saved(app: Parameters<typeof serializeProject>[0]) {
  const { createdAt: _, ...document } = JSON.parse(
    JSON.stringify(await serializeProject(app)),
  );
  return document;
}

describe("project round trip", () => {
  it("saves a reopened session exactly as the session was saved", async () => {
    let notes: unknown = { pinned: [1] };
    disposers.push(
      registerProjectState({
        id: "plugin.acme.notes",
        save: () => notes,
        restore: (state) => {
          notes = state;
        },
      }),
    );
    const { app } = fakeApp();
    await app.primary.addSource(
      new FileDataSource(
        new Trajectory([waterAt(0), waterAt(0.5), waterAt(1)]),
        { filename: "water.xyz", sourceType: "file" },
      ),
    );
    const slice = ModifierRegistry.byType("slice")?.factory();
    if (!slice) throw new Error("slice is not registered");
    app.primary.pipeline.addModifier(slice);
    app.primary.selections.create("oxygen", {
      kind: "expression",
      expression: "element O",
    });
    app.primary.layers.add({
      name: "Oxygen",
      selection: "element O",
      representation: SPACEFILL,
      style: { color: "#ff0000", opacity: 0.6 },
    });
    app.primary.pipeline.setWrapEnabled(true);
    await app.primary.system.seekFrame(2);
    await app.applyPipeline({ fullRebuild: true });

    const second = app.objects.create("Solvent");
    await second.addSource(
      new FileDataSource(new Trajectory([waterAt(5)]), { filename: "s.xyz" }),
    );
    second.root.position = new Vector3(0, 3, 0);
    second.visible = false;

    new AddOverlayCommand(app, {
      type: "arrow3d",
      props: { from: [0, 0, 0], to: [1, 1, 1] },
    }).do();
    new MarkAtomCommand(app, { anchorAtomId: 0, name: "O*" }).do();
    app.measurements.add("distance", [0, 1], undefined);
    app.measurements.add("angle", [1, 0, 2], undefined);
    app.measurements.setFormat({ distanceUnit: "picometer" });
    app.settings.setGrid({ ...app.settings.getGrid(), enabled: true });

    const first = await saved(app);
    const { app: reopened } = fakeApp();
    await hydrateProject(reopened, first);
    const again = await saved(reopened);

    expect(again).toEqual(first);
    expect(first.objects).toHaveLength(2);
    expect(first.overlays.map((o: { type: string }) => o.type)).toEqual([
      "arrow3d",
      "mark_atom",
    ]);
  });

  it("keeps the ids and the order the user gave the pipeline", async () => {
    const { app } = fakeApp();
    await app.primary.addSource(
      new FileDataSource(new Trajectory([waterAt(0)]), { filename: "w.xyz" }),
    );
    const slice = ModifierRegistry.byType("slice")?.factory();
    if (!slice) throw new Error("slice is not registered");
    app.primary.pipeline.addModifier(slice);
    // Below the draws, where placement by capability would never put it.
    app.primary.pipeline.reorderEntry(slice.id, 2);
    const rows = () =>
      app.primary.pipeline.getEntries().map((e) => `${e.id}:${e.name}`);
    const before = rows();

    const { app: reopened } = fakeApp();
    await hydrateProject(reopened, await saved(app));
    expect(
      reopened.primary.pipeline.getEntries().map((e) => `${e.id}:${e.name}`),
    ).toEqual(before);
  });

  it("refuses a pipeline whose ids repeat before touching the scene", async () => {
    const { app } = fakeApp();
    const stale = app.objects.create("Stale");
    const row = {
      id: "Echo",
      type: "slice",
      version: 1,
      enabled: true,
      selection_scope_id: null,
      source_owner_id: null,
    };
    await expect(hydrateProject(app, v3Project([row, row]))).rejects.toThrow(
      /pipeline id "Echo" repeats/,
    );
    expect(app.objects.get(stale.id)).toBe(stale);
  });
});
