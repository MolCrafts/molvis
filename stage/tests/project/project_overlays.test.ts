import { afterEach, describe, expect, it, rstest } from "@rstest/core";
import "../setup_wasm";
import { MarkAtomCommand } from "../../src/commands/mark_atom";
import { AddOverlayCommand } from "../../src/commands/overlays";
import { Arrow3DOverlay } from "../../src/overlays/arrow3d";
import type { MarkAtomOverlay } from "../../src/overlays/mark_atom";
import { MemoryDataSource } from "../../src/pipeline/data_source";
import { hydrateProject } from "../../src/project/hydrate";
import { serializeProject } from "../../src/project/serialize";
import { argonFrame, fakeApp, v3Project } from "./project_fixture";

afterEach(() => {
  rstest.restoreAllMocks();
});

const ARROW = { from: [0, 0, 0], to: [1, 2, 3] };

/** An argon atom drawn by its auto-attached Draw: marks resolve it. */
async function argonScene() {
  const fixture = fakeApp();
  await fixture.app.primary.addSource(
    new MemoryDataSource(argonFrame(), { filename: "ar" }),
  );
  await fixture.app.applyPipeline({ fullRebuild: true });
  return fixture;
}

describe("project overlays", () => {
  it("saves the overlays the user added, not those a modifier derives", async () => {
    const { app } = await argonScene();
    const arrow = new AddOverlayCommand(app, {
      type: "arrow3d",
      props: ARROW,
    }).do();
    app.overlayManager.setVisible(arrow.id, false);
    app.overlayManager.add(
      Arrow3DOverlay.create(app.scene, { from: [0, 0, 0], to: [0, 0, 1] }),
      { derived: true },
    );
    const project = await serializeProject(app);
    expect(project.overlays).toEqual([
      { type: "arrow3d", props: arrow.props, visible: false },
    ]);

    const { app: loaded } = await argonScene();
    new AddOverlayCommand(loaded, { type: "arrow3d", props: ARROW }).do();
    await hydrateProject(loaded, JSON.parse(JSON.stringify(project)));
    const restored = loaded.overlayManager.list();
    expect(restored).toHaveLength(1);
    expect(restored[0].type).toBe("arrow3d");
    expect(restored[0].props).toEqual(arrow.props);
    expect(restored[0].visible).toBe(false);
  });

  it("restores an atom mark on its atom", async () => {
    const { app } = await argonScene();
    new MarkAtomCommand(app, {
      anchorAtomId: 0,
      // Labels draw through Babylon GUI, which needs a canvas Node lacks.
      shape: { kind: "sphere", color: "#ff8800" },
      name: "Ar*",
    }).do();
    const project = JSON.parse(JSON.stringify(await serializeProject(app)));

    const { app: loaded } = fakeApp();
    await hydrateProject(loaded, project);
    const [mark] = loaded.overlayManager.list() as MarkAtomOverlay[];
    expect(mark.type).toBe("mark_atom");
    expect(mark.props.anchorAtomId).toBe(0);
    expect(mark.props.name).toBe("Ar*");
    expect(mark.props.shape).toMatchObject({
      kind: "sphere",
      color: "#ff8800",
    });
  });

  it("skips an overlay type no longer registered, with a warning", async () => {
    const warn = rstest.spyOn(console, "warn").mockImplementation(() => {});
    const { app } = fakeApp();
    await hydrateProject(app, {
      ...v3Project(),
      overlays: [{ type: "plugin.gone.halo", props: {}, visible: true }],
    });
    expect(app.overlayManager.size).toBe(0);
    expect(warn.mock.calls.flat().join(" ")).toMatch(
      /overlay type "plugin\.gone\.halo"/,
    );
  });

  it("refuses an overlay that is no overlay before touching the scene", async () => {
    const { app } = fakeApp();
    const stale = app.objects.create("Stale");
    await expect(
      hydrateProject(app, { ...v3Project(), overlays: [{ type: 3 }] }),
    ).rejects.toThrow(/overlays\[0\]\.type/);
    expect(app.objects.get(stale.id)).toBe(stale);
  });
});
