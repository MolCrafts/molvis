import { expect, it } from "@rstest/core";
import {
  MarkAtomCommand,
  UnmarkAtomCommand,
} from "../../src/commands/mark_atom";
import {
  RemoveOverlayCommand,
  UpdateOverlayCommand,
} from "../../src/commands/overlays";
import { commands } from "../../src/commands/registry";
import { Arrow3DOverlay } from "../../src/overlays/arrow3d";
import { MarkAtomOverlay } from "../../src/overlays/mark_atom";
import { overlayHost } from "./overlay_host";

it("restores automatic label sizing after undoing a fixed font", async () => {
  const { app, overlays, history, labels } = overlayHost();
  const { id } = await history.execute(
    new MarkAtomCommand(app, {
      anchorAtomId: 7,
      label: { text: "C7" },
    }),
  );
  const fontSize = () => {
    overlays.updateScreenPositions();
    return [...labels][0].fontSizeInPixels;
  };
  const automatic = fontSize();
  expect(automatic).toBeGreaterThan(20);
  await history.execute(
    new UpdateOverlayCommand(app, { id, patch: { label: { fontSize: 20 } } }),
  );
  expect(fontSize()).toBe(20);
  await history.undo();
  expect(fontSize()).toBe(automatic);
  await history.undo();
  await history.redo();
  expect(fontSize()).toBe(automatic);
});

it("ignores missing IDs and non-marks on execute, undo and redo", async () => {
  const { app, scene, overlays, history, changes, registryChanges } =
    overlayHost();
  const arrow = overlays.add(
    Arrow3DOverlay.create(scene, { from: [0, 0, 0], to: [1, 0, 0] }),
  );
  for (const id of [arrow.id, "unknown"]) {
    await history.execute(new UnmarkAtomCommand(app, { id }));
    await history.undo();
    await history.redo();
    await commands.execute("unmark_atom", app, { id });
  }
  expect(overlays.get(arrow.id)).toBe(arrow);
  expect(scene.meshes).toHaveLength(2);
  expect(changes).toEqual([]);
  expect(registryChanges).toEqual([`+${arrow.id}`]);
});

it("keeps a missing-ID unmark harmless when the mark returns before redo", async () => {
  const { app, overlays, history } = overlayHost();
  const { id } = await history.execute(
    new MarkAtomCommand(app, { anchorAtomId: 7 }),
  );
  const removal = new UnmarkAtomCommand(app, { id });
  removal.do();
  await history.execute(new UnmarkAtomCommand(app, { id }));
  await history.undo();
  removal.undo();
  const restored = overlays.get(id);
  expect(restored).toBeInstanceOf(MarkAtomOverlay);
  await history.redo();
  expect(overlays.get(id)).toBe(restored);
});

it("restores a marked atom at its current canvas position through repeated history cycles", async () => {
  const {
    app,
    scene,
    overlays,
    history,
    labels,
    place,
    changes,
    registryChanges,
  } = overlayHost();
  const mark = await history.execute(
    new MarkAtomCommand(app, {
      anchorAtomId: 7,
      label: { text: "C7" },
      shape: { opacity: 0.4 },
    }),
  );
  const { id } = mark;
  const original = structuredClone(mark.props);
  const position = () => scene.getTransformNodeByName(`${id}_root`)?.position.x;
  const patch = {
    anchorAtomId: 9,
    label: { text: "C9", fontSize: 20 },
    shape: { color: "#123456" },
  };
  await history.execute(new UpdateOverlayCommand(app, { id, patch }));
  expect(position()).toBe(4);
  const updated = structuredClone(mark.props);
  const sphere = scene.meshes[0];
  await history.execute(new UnmarkAtomCommand(app, { id }));
  expect(sphere.isDisposed()).toBe(true);
  for (let cycle = 0; cycle < 2; cycle++) {
    expect(overlays.size).toBe(0);
    expect(labels.size).toBe(0);
    place(9, 10 + cycle);
    await history.undo();
    const restored = overlays.get(id) as MarkAtomOverlay;
    expect(restored).toBeInstanceOf(MarkAtomOverlay);
    expect(restored).not.toBe(mark);
    expect(restored.props).toEqual(updated);
    expect(position()).toBe(10 + cycle);
    expect([...labels].map((label) => label.text)).toEqual(["C9"]);
    place(7, 20 + cycle);
    await history.undo();
    expect((overlays.get(id) as MarkAtomOverlay).props).toEqual(original);
    expect(position()).toBe(20 + cycle);
    await history.undo();
    expect(scene.meshes).toHaveLength(0);
    expect(labels.size).toBe(0);
    place(7, 30 + cycle);
    await history.redo();
    expect(position()).toBe(30 + cycle);
    expect([...labels].map((label) => label.text)).toEqual(["C7"]);
    await history.redo();
    expect(position()).toBe(10 + cycle);
    expect(scene.meshes).toHaveLength(1);
    await history.redo();
  }
  expect(registryChanges).toEqual(changes);
  expect(changes).toEqual(
    Array(5)
      .fill([`+${id}`, `~${id}`, `-${id}`])
      .flat(),
  );
});

it("restores a registry mark removed by the generic command without recording registry actions", async () => {
  const { app, overlays, history, place, scene } = overlayHost();
  const mark = await commands.execute<
    { anchorAtomId: number },
    MarkAtomOverlay
  >("mark_atom", app, { anchorAtomId: 7 });
  expect(history.canUndo()).toBe(false);
  await history.execute(new RemoveOverlayCommand(app, { id: mark.id }));
  place(7, 8);
  await history.undo();
  expect(overlays.get(mark.id)).toBeInstanceOf(MarkAtomOverlay);
  expect(scene.getTransformNodeByName(`${mark.id}_root`)?.position.x).toBe(8);
  await commands.execute("unmark_atom", app, { id: mark.id });
  expect(overlays.size).toBe(0);
  expect(history.canUndo()).toBe(false);
  expect(history.canRedo()).toBe(true);
});

it.each([12, 20])(
  "replays a pinned %i px mark after projecting its automatic size on undo",
  async (fontSize) => {
    const { app, history, overlays, labels } = overlayHost();
    const { id } = await history.execute(
      new MarkAtomCommand(app, { anchorAtomId: 7, label: { text: "C7" } }),
    );
    const projectedSize = () => {
      overlays.updateScreenPositions();
      return [...labels][0].fontSizeInPixels;
    };
    await history.execute(
      new UpdateOverlayCommand(app, { id, patch: { label: { fontSize } } }),
    );
    expect(projectedSize()).toBe(fontSize);
    for (let cycle = 0; cycle < 2; cycle++) {
      await history.undo();
      expect(projectedSize()).toBeGreaterThan(20);
      await history.redo();
      expect(projectedSize()).toBe(fontSize);
    }
  },
);

it("replays a user mark after registry unmark removed it before undo", async () => {
  const { app, history, overlays, scene, changes, place } = overlayHost();
  const mark = await history.execute(
    new MarkAtomCommand(app, { anchorAtomId: 7, label: { text: "C7" } }),
  );
  const { id } = mark;
  await commands.execute("unmark_atom", app, { id });
  await history.undo();
  expect(changes).toEqual([`+${id}`, `-${id}`]);
  place(7, 5);
  await history.redo();
  expect(overlays.list().map((item) => item.id)).toEqual([id]);
  expect(overlays.get(id)).not.toBe(mark);
  expect(scene.getTransformNodeByName(`${id}_root`)?.position.x).toBe(5);
  expect(changes).toEqual([`+${id}`, `-${id}`, `+${id}`]);
});
