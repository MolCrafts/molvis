import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { hydrateProject } from "../../src/project/hydrate";
import { serializeProject } from "../../src/project/serialize";
import { emptyProject, fakeApp, v3Project } from "./project_fixture";

/** Three argon atoms, an L of 2 Å legs, drawn by an auto-attached Draw. */
async function threeAtoms() {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", ["Ar", "Ar", "Ar"]);
  atoms.set("x", new Float64Array([0, 2, 2]));
  atoms.set("y", new Float64Array([0, 0, 2]));
  atoms.set("z", new Float64Array([0, 0, 0]));
  frame.set("atoms", atoms);
  const fixture = fakeApp();
  await fixture.app.primary.addSource(
    new MemoryDataSource(frame, { filename: "ar3" }),
  );
  await fixture.app.applyPipeline({ fullRebuild: true });
  return fixture;
}

describe("project measurements", () => {
  it("saves the measurements and their format, and measures them on load", async () => {
    const { app } = await threeAtoms();
    app.measurements.add("distance", [0, 1], undefined);
    app.measurements.add("angle", [0, 1, 2], undefined);
    app.measurements.setFormat({ precision: 1 });
    const project = JSON.parse(JSON.stringify(await serializeProject(app)));
    expect(project.measurements).toEqual({
      format: { distanceUnit: "angstrom", angleUnit: "degrees", precision: 1 },
      items: [
        { kind: "distance", atoms: [0, 1] },
        { kind: "angle", atoms: [0, 1, 2] },
      ],
    });

    const { app: loaded } = fakeApp();
    loaded.measurements.add("distance", [5, 6], undefined);
    await hydrateProject(loaded, project);
    expect(loaded.measurements.readings().map((r) => r.value)).toEqual([
      "2.0 Å",
      "90.0°",
    ]);
  });

  it("loads a project saved before measurements were kept with none", async () => {
    const { app } = fakeApp();
    app.measurements.add("distance", [0, 1], undefined);
    await hydrateProject(app, emptyProject());
    expect(app.measurements.items).toEqual([]);
  });

  it("refuses a malformed measurement before touching the scene", async () => {
    const { app } = fakeApp();
    const stale = app.objects.create("Stale");
    await expect(
      hydrateProject(app, {
        ...v3Project(),
        measurements: {
          format: {
            distanceUnit: "angstrom",
            angleUnit: "degrees",
            precision: 2,
          },
          items: [{ kind: "angle", atoms: [0, 1] }],
        },
      }),
    ).rejects.toThrow(/measurements\.items\[0\]\.atoms/);
    expect(app.objects.get(stale.id)).toBe(stale);
  });
});
