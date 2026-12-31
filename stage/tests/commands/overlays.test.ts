import { type StandardMaterial, Vector3 } from "@babylonjs/core";
import { expect, it } from "@rstest/core";
import {
  AddOverlayCommand,
  RemoveOverlayCommand,
  UpdateOverlayCommand,
} from "../../src/commands/overlays";
import { commands } from "../../src/commands/registry";
import { Arrow3DOverlay } from "../../src/overlays/arrow3d";
import { LineSystemOverlay } from "../../src/overlays/line_system";
import { PointMarkersOverlay } from "../../src/overlays/point_markers";
import { RegionWireframeOverlay } from "../../src/overlays/region_wireframe";
import type { Arrow3DProps, Overlay } from "../../src/overlays/types";
import type { VectorFieldOverlay } from "../../src/overlays/vector_field";
import { overlayHost } from "./overlay_host";

it("replays an arrow's full edit history with stable IDs and fresh meshes", async () => {
  const { app, scene, overlays, history, changes, registryChanges } =
    overlayHost();
  const arrow = (await history.execute(
    new AddOverlayCommand(app, {
      type: "arrow3d",
      from: [1, 2, 3],
      to: [4, 5, 6],
    }),
  )) as Arrow3DOverlay;
  const { id } = arrow;
  const before = structuredClone(arrow.props);
  const patch = { color: "#224466", to: [8, 9, 10] };
  await history.execute(new UpdateOverlayCommand(app, { id, patch }));
  const after = structuredClone(arrow.props);
  expect(after).toEqual({ ...before, ...patch });
  const shaft = scene.getMeshByName(`${id}_shaft`)!;
  await history.execute(new RemoveOverlayCommand(app, { id }));
  expect(shaft.isDisposed()).toBe(true);
  patch.to[0] = 100;
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(overlays.size).toBe(0);
    expect(scene.meshes).toHaveLength(0);
    await history.undo();
    const restored = overlays.get(id) as Arrow3DOverlay;
    expect(restored).toBeInstanceOf(Arrow3DOverlay);
    expect(restored).not.toBe(arrow);
    expect(restored.props).toEqual(after);
    expect(scene.meshes).toHaveLength(2);
    await history.undo();
    expect((overlays.get(id) as Arrow3DOverlay).props).toEqual(before);
    await history.undo();
    expect(overlays.size).toBe(0);
    expect(scene.meshes).toHaveLength(0);
    await history.redo();
    expect((overlays.get(id) as Arrow3DOverlay).props).toEqual(before);
    await history.redo();
    expect((overlays.get(id) as Arrow3DOverlay).props).toEqual(after);
    await history.redo();
  }
  expect(registryChanges).toEqual(changes);
  expect(changes).toEqual(
    Array(5)
      .fill([`+${id}`, `~${id}`, `-${id}`])
      .flat(),
  );
});

it("keeps hidden overlays hidden and restores their registry order", async () => {
  const { app, overlays, history } = overlayHost();
  const { id } = await history.execute(
    new AddOverlayCommand(app, {
      type: "arrow2d",
      from: [0, 0, 0],
      to: [0, 1, 0],
    }),
  );
  const other = await history.execute(
    new AddOverlayCommand(app, {
      type: "arrow3d",
      from: [0, 0, 0],
      to: [1, 0, 0],
    }),
  );
  overlays.setVisible(id, false);
  await history.execute(
    new UpdateOverlayCommand(app, { id, patch: { dashed: true } }),
  );
  expect(overlays.get(id)?.visible).toBe(false);
  await history.execute(new RemoveOverlayCommand(app, { id }));
  await history.undo();
  expect(overlays.list().map((o) => o.id)).toEqual([id, other.id]);
  expect(overlays.get(id)?.visible).toBe(false);
  await history.undo();
  expect(overlays.get(id)?.visible).toBe(false);
});

it("resyncs restored text labels and rolls back a missing anchor", async () => {
  const { app, overlays, history, labels, changes, place } = overlayHost();
  const { id } = await history.execute(
    new AddOverlayCommand(app, {
      type: "text_label",
      position: [0, 0, 0],
      anchorAtomId: 7,
      text: "C7",
    }),
  );
  const left = () => {
    overlays.updateScreenPositions();
    return [...labels][0].leftInPixels;
  };
  const initial = left();
  expect(() =>
    history.execute(
      new UpdateOverlayCommand(app, {
        id,
        patch: { anchorAtomId: 99, text: "missing" },
      }),
    ),
  ).toThrow("Missing canvas atom");
  expect(left()).toBe(initial);
  expect([...labels].map((label) => label.text)).toEqual(["C7"]);
  await history.undo();
  expect(labels.size).toBe(0);
  place(7, 1.25);
  await history.redo();
  expect(left()).toBeGreaterThan(initial);
  expect(changes).toEqual([`+${id}`, `-${id}`, `+${id}`]);
});

it("restores independent typed buffers after vector field removal", async () => {
  const { app, overlays, history, scene } = overlayHost();
  const field = (await history.execute(
    new AddOverlayCommand(app, {
      type: "vector_field",
      positions: new Float32Array([0, 0, 0]),
      vectors: new Float32Array([1, 2, 3]),
    }),
  )) as VectorFieldOverlay;
  await history.execute(new RemoveOverlayCommand(app, { id: field.id }));
  field.props.vectors.fill(0);
  await history.undo();
  const restored = overlays.get(field.id) as VectorFieldOverlay;
  expect(restored.props.vectors).toEqual(new Float32Array([1, 2, 3]));
  expect(scene.meshes).toHaveLength(2);
});

it("restores built-in overlays added directly to the manager", async () => {
  const { app, scene, overlays, history } = overlayHost();
  const items = [
    LineSystemOverlay.create(scene, {
      lines: [
        [
          { x: 0, y: 0, z: 0 },
          { x: 1, y: 0, z: 0 },
        ],
      ],
    }),
    PointMarkersOverlay.create(scene, { points: [{ position: [1, 2, 3] }] }),
    new RegionWireframeOverlay("region", { kind: "sphere", radius: 2 }, scene),
  ];
  overlays.addMany(items);
  for (const { id } of items)
    await history.execute(new RemoveOverlayCommand(app, { id }));
  expect(scene.meshes).toHaveLength(0);
  for (const _ of items) await history.undo();
  expect(overlays.list().map((o) => o.id)).toEqual(items.map((o) => o.id));
  expect(scene.meshes).toHaveLength(3);
  for (const item of items) expect(overlays.get(item.id)).not.toBe(item);
});

it("leaves the user's redo stack intact during registry edits", async () => {
  const { app, overlays, history } = overlayHost();
  const spec = {
    type: "arrow3d",
    from: [0, 0, 0],
    to: [1, 0, 0],
  } satisfies Arrow3DProps & { type: "arrow3d" };
  const arrow = await history.execute(new AddOverlayCommand(app, spec));
  await history.undo();
  const { id } = await commands.execute<typeof spec, Overlay>(
    "add_overlay",
    app,
    spec,
  );
  await commands.execute("update_overlay", app, {
    id,
    patch: { opacity: 0.5 },
  });
  await commands.execute("remove_overlay", app, { id });
  expect(history.canUndo()).toBe(false);
  expect(history.canRedo()).toBe(true);
  await history.redo();
  expect(overlays.list().map((o) => o.id)).toEqual([arrow.id]);
});

it("replays a user arrow after registry removal before undo", async () => {
  const { app, history, overlays, changes } = overlayHost();
  const arrow = await history.execute(
    new AddOverlayCommand(app, {
      type: "arrow3d",
      from: [0, 0, 0],
      to: [1, 2, 3],
    }),
  );
  const { id } = arrow;
  await commands.execute("remove_overlay", app, { id });
  await history.undo();
  expect(changes).toEqual([`+${id}`, `-${id}`]);
  await history.redo();
  expect(overlays.list().map((item) => item.id)).toEqual([id]);
  expect(overlays.get(id)).not.toBe(arrow);
  expect(changes).toEqual([`+${id}`, `-${id}`, `+${id}`]);
});

it("replays vector field material colors across update and removal", async () => {
  const { app, history, scene } = overlayHost();
  const { id } = await history.execute(
    new AddOverlayCommand(app, {
      type: "vector_field",
      positions: new Float32Array([0, 0, 0]),
      vectors: new Float32Array([1, 0, 0]),
      colorMode: "uniform",
      color: "#ff0000",
    }),
  );
  const colors = () =>
    scene.meshes.map((mesh) =>
      (mesh.material as StandardMaterial).diffuseColor.toHexString(),
    );
  const before = colors();
  await history.execute(
    new UpdateOverlayCommand(app, { id, patch: { color: "#00ff00" } }),
  );
  const edited = colors();
  await history.execute(new RemoveOverlayCommand(app, { id }));
  await history.undo();
  const restored = colors();
  await history.undo();
  expect(colors()).toEqual(before);
  expect(restored).toEqual(edited);
  expect(edited).not.toEqual(before);
  await history.redo();
  expect(colors()).toEqual(edited);
});

it("replays line coordinates supplied as Babylon vectors on update and removal", async () => {
  const { app, scene, overlays, history } = overlayHost();
  const line = overlays.add(
    LineSystemOverlay.create(scene, {
      lines: [[new Vector3(1, 2, 3), new Vector3(4, 5, 6)]],
    }),
  );
  const positions = () =>
    Array.from(scene.meshes[0].getVerticesData("position")!);
  const before = positions();
  expect(before).toEqual([1, 2, 3, 4, 5, 6]);
  const { id } = line;
  await history.execute(new RemoveOverlayCommand(app, { id }));
  await history.undo();
  expect(positions()).toEqual(before);
  await history.execute(
    new UpdateOverlayCommand(app, {
      id,
      patch: { lines: [[new Vector3(7, 8, 9), new Vector3(4, 5, 6)]] },
    }),
  );
  expect(positions()).toEqual([7, 8, 9, 4, 5, 6]);
  await history.undo();
  expect(positions()).toEqual(before);
});

it("keeps user history usable when a plugin overlay cannot be restored", async () => {
  const { app, history, overlays } = overlayHost();
  let disposed = false;
  const { id } = overlays.add({
    id: "plugin-guide",
    type: "guide",
    visible: true,
    dispose() {
      disposed = true;
    },
  });
  const arrow = await history.execute(
    new AddOverlayCommand(app, {
      type: "arrow3d",
      from: [0, 0, 0],
      to: [1, 2, 3],
    }),
  );
  expect(() => {
    history.execute(new RemoveOverlayCommand(app, { id }));
  }).toThrow();
  expect(disposed).toBe(false);
  expect(overlays.get(id)).toBeDefined();
  await history.undo();
  expect(overlays.get(arrow.id)).toBeUndefined();
  await commands.execute("remove_overlay", app, { id });
  expect(disposed).toBe(true);
  expect(overlays.get(id)).toBeUndefined();
  expect(history.canRedo()).toBe(true);
});
