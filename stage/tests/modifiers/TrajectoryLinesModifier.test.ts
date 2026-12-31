import "../setup_wasm";
import { NullEngine, Scene, VertexBuffer } from "@babylonjs/core";
import { toDomainUint } from "@molcrafts/molvis-core";
import { Frame } from "@molcrafts/molvis-core/molrs";
import { afterEach, describe, expect, it } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { loadTextTrajectory } from "../../src/io/reader";
import { TrajectoryLinesModifier } from "../../src/modifiers/TrajectoryLinesModifier";
import { OverlayManager } from "../../src/overlays/overlay_manager";
import { FileDataSource } from "../../src/pipeline/data_source";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { createDefaultContext, SelectionMask } from "../../src/pipeline/types";
import { extendFrames } from "../../src/system/source_composition";
import { Trajectory } from "../../src/system/trajectory";
import {
  encodeFrame,
  rehydrateFrame,
} from "../../src/transport/trajectory_worker/frame_codec";

function frame(xs: number[], ids?: number[]): Frame {
  const result = new Frame();
  const atoms = result.createBlock("atoms");
  if (ids) atoms.set("id", toDomainUint(ids));
  atoms.set("x", Float64Array.from(xs));
  atoms.set("y", new Float64Array(xs.length));
  atoms.set("z", new Float64Array(xs.length));
  return result;
}

const engines: NullEngine[] = [];
afterEach(() => {
  for (const engine of engines.splice(0)) engine.dispose();
});

function setup(trajectory: Trajectory) {
  const engine = new NullEngine();
  engines.push(engine);
  const scene = new Scene(engine);
  const system = { trajectory };
  const overlayManager = new OverlayManager(scene);
  const pipeline = new ModifierPipeline();
  const app = {
    scene,
    system,
    overlayManager,
    modifierPipeline: pipeline,
    events: { emit() {} },
  } as unknown as MolvisApp;
  const modifier = new TrajectoryLinesModifier();
  pipeline.addModifier(modifier);
  async function draw(input: Frame, selection?: SelectionMask) {
    const context = createDefaultContext(
      input,
      app,
      system.trajectory.currentIndex,
    );
    if (selection) context.currentSelection = selection;
    expect(await modifier.apply(input, context)).toBe(input);
    for (const effect of context.postRenderEffects) effect();
  }
  function positions() {
    expect(scene.meshes).toHaveLength(1);
    return Array.from(
      scene.meshes[0].getVerticesData(VertexBuffer.PositionKind)!,
    );
  }
  return {
    app,
    system,
    overlayManager,
    scene,
    modifier,
    pipeline,
    draw,
    positions,
  };
}

describe("Generate trajectory lines", () => {
  it("draws 19 ordered points from a 36-frame async XYZ, reuses them on seek and removes the overlay", async () => {
    const xyz = Array.from(
      { length: 36 },
      (_, i) => `2\nframe ${i}\nH 0 0 0\nHe ${i} ${i + 1} 2\n`,
    ).join("");
    const source = loadTextTrajectory(xyz, "motion.xyz");
    const reads: number[] = [];
    const trajectory = Trajectory.fromAsyncProvider({
      length: source.trajectory.requireCompleteLength("motion.xyz"),
      get: async (index) => {
        reads.push(index);
        return rehydrateFrame(
          encodeFrame(await source.trajectory.frame(index), index),
        );
      },
    });
    try {
      const { modifier, pipeline, overlayManager, scene, draw, positions } =
        setup(trajectory);
      modifier.setFrameStride(2);
      const selected = SelectionMask.fromIndices(2, [1]);
      await draw(await trajectory.frame(0), selected);
      const samples = [...Array.from({ length: 18 }, (_, i) => i * 2), 35];
      expect(reads).toEqual(samples);
      expect(positions()).toEqual(samples.flatMap((i) => [i, i + 1, 2]));
      const mesh = scene.meshes[0];
      expect(trajectory.currentFrame.get("atoms").nRows).toBe(2);
      trajectory.seek(34);
      await draw(trajectory.currentFrame, selected);
      expect(reads).toEqual(samples);
      expect(scene.meshes[0]).toBe(mesh);
      modifier.setOpacity(0.5);
      await draw(trajectory.currentFrame, selected);
      expect(scene.meshes[0].material?.alpha).toBe(0.5);
      expect(reads).toEqual(samples);
      pipeline.removeEntry(modifier.id);
      expect(overlayManager.size).toBe(0);
      expect(scene.meshes).toHaveLength(0);
    } finally {
      trajectory.dispose();
      source.dispose();
    }
  });

  it("follows IDs across reordered rows and recomputes on selection, stride and frame edits", async () => {
    const input = frame([1, 10], [7, 42]);
    const other = frame([20, 2], [42, 7]);
    const trajectory = new Trajectory([input, other, frame([3, 30], [7, 42])]);
    const { draw, positions, modifier } = setup(trajectory);
    const first = SelectionMask.fromIndices(2, [0]);
    const second = SelectionMask.fromIndices(2, [1]);
    await draw(input, second);
    expect(positions()).toEqual([10, 0, 0, 20, 0, 0, 30, 0, 0]);
    await draw(other, second);
    expect(positions()).toEqual([1, 0, 0, 2, 0, 0, 3, 0, 0]);
    modifier.setFrameStride(2);
    await draw(input, first);
    expect(positions()).toEqual([1, 0, 0, 3, 0, 0]);
    trajectory.replaceFrame(2, frame([9, 30], [7, 42]));
    await draw(input, first);
    expect(positions()).toEqual([1, 0, 0, 9, 0, 0]);
  });

  it.each([
    { source: "eager", topologyIds: [7, 42], selectedRow: 1 },
    { source: "streamed", topologyIds: [42, 7], selectedRow: 0 },
    { source: "explicit IDs", topologyIds: [42, 7], selectedRow: 0 },
  ])("tracks a composed topology atom with $source coordinates", async ({
    source,
    topologyIds,
    selectedRow,
  }) => {
    const topology = new Trajectory([frame([0, 0], topologyIds)]);
    // Without IDs the coordinate rows are in increasing topology ID order.
    const coords = (i: number) =>
      source === "explicit IDs"
        ? frame([40 + i, i], [42, 7])
        : frame([i, 40 + i]);
    const trajectory =
      source === "eager"
        ? new Trajectory([coords(0), coords(1), coords(2)])
        : Trajectory.fromAsyncProvider({
            length: 3,
            get: async (i) => coords(i),
          });
    const { pipeline, draw, positions } = setup(trajectory);
    pipeline.addSource(new FileDataSource(topology));
    pipeline.addSource(new FileDataSource(trajectory));
    const input = await pipeline.composeHead(0);
    await draw(input, SelectionMask.fromIndices(2, [selectedRow]));
    expect(positions()).toEqual([40, 0, 0, 41, 0, 0, 42, 0, 0]);
  });

  it.each([
    "inferred",
    "explicit",
  ])("tracks %s IDs when only the topology supplies source_id", async (mode) => {
    const topology = extendFrames([frame([0], [2]), frame([0], [1])]);
    const trajectory = Trajectory.fromAsyncProvider({
      length: 2,
      async get(i) {
        if (mode === "inferred") return frame([10 + i, 20 + i]);
        return i === 0 ? frame([10, 20], [1, 2]) : frame([21, 11], [2, 1]);
      },
    });
    const { pipeline, draw, positions, overlayManager } = setup(trajectory);
    pipeline.addSource(new FileDataSource(new Trajectory([topology])));
    pipeline.addSource(new FileDataSource(trajectory));
    const input = await pipeline.composeHead(0);
    const selection = SelectionMask.fromIndices(2, [0]);
    await draw(input, selection);
    expect(positions()).toEqual([20, 0, 0, 21, 0, 0]);
    trajectory.replaceFrame(1, frame([31, 11], [3, 1]));
    await expect(draw(input, selection)).rejects.toThrow(/frame 1/);
    expect(overlayManager.size).toBe(0);
  });

  it("respects source IDs on the stream even when the topology also has them", async () => {
    const topology = extendFrames([frame([0], [2]), frame([0], [1])]);
    const trajectory = new Trajectory([
      frame([10, 20], [1, 2]),
      extendFrames([frame([11], [1]), frame([21], [2])]),
    ]);
    const { pipeline, draw, overlayManager } = setup(trajectory);
    pipeline.addSource(new FileDataSource(new Trajectory([topology])));
    pipeline.addSource(new FileDataSource(trajectory));
    const input = await pipeline.composeHead(0);
    // At frame 1, ID 2 belongs to source 1 instead of the selected source 0.
    await expect(
      draw(input, SelectionMask.fromIndices(2, [0])),
    ).rejects.toThrow(/frame 1.*0:2/);
    expect(overlayManager.size).toBe(0);
  });

  it("keeps a capped selection across row reordering until the selected IDs change", async () => {
    const reads: number[] = [];
    const trajectory = Trajectory.fromAsyncProvider({
      length: 20,
      async get(i) {
        reads.push(i);
        return i % 2
          ? frame([40 + i, i, 99], [42, 7, 99])
          : frame([i, 99, 40 + i], [7, 99, 42]);
      },
    });
    const { draw, modifier, positions } = setup(trajectory);
    modifier.setMaxAtoms(1);
    const indices = Array.from({ length: 20 }, (_, i) => i);
    await draw(await trajectory.frame(0), SelectionMask.fromIndices(3, [0, 2]));
    expect(positions()).toEqual(indices.flatMap((i) => [i, 0, 0]));
    trajectory.seek(19);
    // Both selections contain IDs 7 and 42, now in the opposite order.
    await draw(trajectory.currentFrame, SelectionMask.fromIndices(3, [0, 1]));
    const readsAfterSeek = [...reads];
    const positionsAfterSeek = positions();
    await draw(trajectory.currentFrame, SelectionMask.fromIndices(3, [0]));
    expect(positions()).toEqual(indices.flatMap((i) => [40 + i, 0, 0]));
    expect(readsAfterSeek).toEqual(indices);
    expect(positionsAfterSeek).toEqual(indices.flatMap((i) => [i, 0, 0]));
  });

  it.each([
    7, 99,
  ])("tracks a unique capped ID despite duplicate IDs on other sources (middle ID %i)", async (middleId) => {
    // Two files reuse ID 42. Only ID 7 has a path under the cap.
    const extend = (part: Frame) => extendFrames([part, frame([50], [42])]);
    const input = extend(frame([1, 40], [7, 42]));
    const middle = extend(frame([41, 2], [42, middleId]));
    const last = extend(frame([3, 42], [7, 42]));
    const { draw, modifier, positions, overlayManager } = setup(
      new Trajectory([input, middle, last]),
    );
    modifier.setMaxAtoms(1);
    if (middleId === 7) {
      await draw(input);
      expect(positions()).toEqual([1, 0, 0, 2, 0, 0, 3, 0, 0]);
    } else {
      await expect(draw(input)).rejects.toThrow(/frame 1.*7/);
      expect(overlayManager.size).toBe(0);
    }
  });

  it.each([
    2, 3,
  ])("distinguishes selected rows sharing IDs across files with Max atoms %i", async (limit) => {
    const combined = (i: number) =>
      extendFrames([
        frame([10 + i, 20 + i], [7, 42]),
        frame([30 + i, 40 + i], [7, 42]),
      ]);
    const input = combined(0);
    const { draw, modifier, positions } = setup(
      new Trajectory([input, combined(1)]),
    );
    modifier.setMaxAtoms(limit);
    const path = (x: number) => [x, 0, 0, x + 1, 0, 0];
    // Both selections contain IDs 7, 42 and 42, but from different rows.
    await draw(input, SelectionMask.fromIndices(4, [1, 2, 3]));
    expect(positions()).toEqual([20, 30, 40].slice(0, limit).flatMap(path));
    await draw(input, SelectionMask.fromIndices(4, [0, 1, 3]));
    expect(positions()).toEqual([10, 20, 40].slice(0, limit).flatMap(path));
  });

  it("uses chosen row indices when an ID repeats within a source", async () => {
    const input = frame([10, 20], [7, 7]);
    const { draw, positions } = setup(
      new Trajectory([input, frame([11, 21], [7, 7])]),
    );
    await draw(input, SelectionMask.fromIndices(2, [1]));
    expect(positions()).toEqual([20, 0, 0, 21, 0, 0]);
    await draw(input, SelectionMask.fromIndices(2, [0]));
    expect(positions()).toEqual([10, 0, 0, 11, 0, 0]);
  });

  it("keeps a unique capped path when an unrelated repeated ID moves ahead of it", async () => {
    const input = frame([10, 20, 30], [7, 42, 42]);
    const next = frame([21, 11, 31], [42, 7, 42]);
    const { draw, modifier, positions, scene } = setup(
      new Trajectory([input, next]),
    );
    modifier.setMaxAtoms(1);
    await draw(input);
    const mesh = scene.meshes[0];
    await draw(next);
    expect(positions()).toEqual([10, 0, 0, 11, 0, 0]);
    expect(scene.meshes[0]).toBe(mesh);
  });

  it("follows full-width IDs within their source and reports a missing pair", async () => {
    const id = 1n << 63n;
    const combined = (x: number, y: number, ids: bigint[]) => {
      const first = frame([10]);
      first.get("atoms").set("id", BigUint64Array.of(id));
      const second = frame([x, y]);
      second.get("atoms").set("id", BigUint64Array.from(ids));
      return extendFrames([first, second]);
    };
    const input = combined(20, 30, [id, id + 1n]);
    const trajectory = new Trajectory([input, combined(31, 21, [id + 1n, id])]);
    const { draw, positions, overlayManager } = setup(trajectory);
    const selected = SelectionMask.fromIndices(3, [1]);
    await draw(input, selected);
    expect(positions()).toEqual([20, 0, 0, 21, 0, 0]);
    trajectory.replaceFrame(1, combined(31, 41, [id + 1n, id + 2n]));
    await expect(draw(input, selected)).rejects.toThrow(
      /frame 1.*9223372036854775808/,
    );
    expect(overlayManager.size).toBe(0);
  });

  it("reports the failing frame, clears stale paths and can retry", async () => {
    const input = frame([1]);
    const { system, draw, overlayManager } = setup(
      new Trajectory([input, frame([2])]),
    );
    await draw(input);
    let failed = false;
    system.trajectory = Trajectory.fromAsyncProvider({
      length: 3,
      async get(index) {
        if (index === 1 && !failed) {
          failed = true;
          throw new Error("truncated record");
        }
        return frame([index]);
      },
    });
    await expect(draw(input)).rejects.toThrow(/frame 1.*truncated record/);
    expect(overlayManager.size).toBe(0);
    await draw(input);
    expect(overlayManager.size).toBe(1);
  });

  it("rejects missing IDs, rows and coordinates without bridging the gap", async () => {
    const input = frame([1, 2], [7, 42]);
    const { draw, system, overlayManager } = setup(
      new Trajectory([input, frame([3, 4], [7, 99]), input]),
    );
    await expect(draw(input)).rejects.toThrow(/frame 1.*42/);
    const noIds = frame([1, 2]);
    system.trajectory = new Trajectory([input, noIds, input]);
    await expect(draw(input)).rejects.toThrow(/frame 1.*(atom|ID)/i);
    system.trajectory = new Trajectory([noIds, frame([3]), noIds]);
    await expect(draw(noIds)).rejects.toThrow(/frame 1.*atom/);
    system.trajectory = new Trajectory([noIds, new Frame(), noIds]);
    await expect(draw(noIds)).rejects.toThrow(/frame 1.*atoms/);
    system.trajectory = new Trajectory([noIds, frame([3, NaN]), noIds]);
    await expect(draw(noIds)).rejects.toThrow(/frame 1.*coordinates/);
    expect(overlayManager.size).toBe(0);
  });

  it("stops a pending scan when removed", async () => {
    const reads: number[] = [];
    const input = frame([1]);
    const trajectory = Trajectory.fromAsyncProvider({
      length: 20,
      async get(index) {
        reads.push(index);
        return frame([index]);
      },
    });
    const { draw, pipeline, modifier, overlayManager } = setup(trajectory);
    const pending = draw(input);
    pipeline.removeEntry(modifier.id);
    await pending;
    expect(reads).toEqual([0]);
    expect(overlayManager.size).toBe(0);
  });

  it("draws nothing for a single frame or a step removed before rendering", async () => {
    const input = frame([1]);
    const { app, system, modifier, pipeline, draw, overlayManager } = setup(
      new Trajectory([input, frame([2])]),
    );
    await draw(input);
    system.trajectory = new Trajectory([input]);
    await draw(input);
    expect(overlayManager.size).toBe(0);
    system.trajectory.addFrame(frame([2]));
    const context = createDefaultContext(input, app);
    await modifier.apply(input, context);
    pipeline.removeEntry(modifier.id);
    for (const effect of context.postRenderEffects) effect();
    expect(overlayManager.size).toBe(0);
  });
});
