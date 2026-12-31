import { Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { UnwrapTrajectoriesModifier } from "../../src/modifiers/UnwrapTrajectoriesModifier";
import {
  FileDataSource,
  MemoryDataSource,
} from "../../src/pipeline/data_source";
import { ModifierPipeline } from "../../src/pipeline/pipeline";
import { createDefaultContext } from "../../src/pipeline/types";
import { Trajectory } from "../../src/system/trajectory";

function frameAt(...x: number[]): Frame {
  const frame = new Frame();
  const atoms = frame.createBlock("atoms");
  atoms.set("x", new Float64Array(x));
  atoms.set("y", new Float64Array(x.length));
  atoms.set("z", new Float64Array(x.length));
  frame.box = new Box(
    Cell.lengths(new Float64Array([10, 10, 10])),
    new Float64Array(3),
    [true, true, true],
  );
  return frame;
}

async function unwrap(
  mod: UnwrapTrajectoriesModifier,
  trajectory: Trajectory | undefined,
  index: number,
  input?: Frame,
): Promise<number[]> {
  const frame = input ?? (await trajectory!.frame(index));
  const app = { system: { trajectory } } as MolvisApp;
  const output = await mod.apply(
    frame,
    createDefaultContext(frame, app, index),
  );
  return Array.from(output.get("atoms").copy("x") as Float64Array);
}

describe("UnwrapTrajectoriesModifier", () => {
  test("accumulates adjacent inputs even without a trajectory", async () => {
    const mod = new UnwrapTrajectoriesModifier();
    expect(await unwrap(mod, undefined, 0, frameAt(9))).toEqual([9]);
    expect(await unwrap(mod, undefined, 1, frameAt(1))).toEqual([11]);
    expect(await unwrap(mod, undefined, 0, frameAt(5))).toEqual([5]);
    await expect(unwrap(mod, undefined, 3, frameAt(5))).rejects.toThrow(
      /trajectory/i,
    );
  });

  test("plays, jumps, steps back and revisits across multiple crossings", async () => {
    const reads: number[] = [];
    let pending = false;
    const trajectory = Trajectory.fromAsyncProvider({
      length: 26,
      async get(index) {
        expect(pending).toBe(false);
        pending = true;
        reads.push(index);
        await Promise.resolve();
        pending = false;
        return frameAt((9 + 3 * index) % 10);
      },
    });
    const mod = new UnwrapTrajectoriesModifier();
    expect(await unwrap(mod, trajectory, 0)).toEqual([9]);
    expect(await unwrap(mod, trajectory, 25)).toEqual([84]);
    expect(reads).toEqual([
      0,
      25,
      ...Array.from({ length: 24 }, (_, i) => i + 1),
    ]);
    for (const i of [24, 24, 5, 25]) {
      expect(await unwrap(mod, trajectory, i)).toEqual([9 + 3 * i]);
    }
    const player = new UnwrapTrajectoriesModifier();
    for (let i = 0; i <= 25; i++) {
      expect(await unwrap(player, trajectory, i)).toEqual([9 + 3 * i]);
    }
  });

  test("reports a failed intermediate read and retries the whole gap", async () => {
    let fail = true;
    const trajectory = Trajectory.fromAsyncProvider({
      length: 4,
      async get(i) {
        if (i === 2 && fail) throw new Error("truncated data");
        return frameAt((9 + i * 4) % 10);
      },
    });
    const mod = new UnwrapTrajectoriesModifier();
    await expect(unwrap(mod, trajectory, 3)).rejects.toThrow(
      /frame 2.*truncated data/i,
    );
    fail = false;
    expect(await unwrap(mod, trajectory, 3)).toEqual([21]);
  });

  test("rejects an edit to an already read frame during a jump", async () => {
    const trajectory = Trajectory.fromAsyncProvider({
      length: 3,
      async get(i) {
        if (i === 1) trajectory.replaceFrame(0, frameAt(9));
        return frameAt(1 + i);
      },
    });
    const mod = new UnwrapTrajectoriesModifier();
    await expect(unwrap(mod, trajectory, 2)).rejects.toThrow(
      /changed during replay/,
    );
    expect(await unwrap(mod, trajectory, 2)).toEqual([13]);
  });

  test("uses each step's own periodic axes and cell length", async () => {
    const frames = [frameAt(1), frameAt(11), frameAt(8)];
    frames[1].box = new Box(
      Cell.lengths(Float64Array.of(12, 10, 10)),
      new Float64Array(3),
      [true, false, true],
    );
    frames[1].get("atoms").set("y", Float64Array.of(9));
    frames[1].get("atoms").set("z", Float64Array.of(9));
    frames[2].get("atoms").set("y", Float64Array.of(8));
    frames[2].get("atoms").set("z", Float64Array.of(8));
    const trajectory = new Trajectory(frames);
    const app = { system: { trajectory } } as MolvisApp;
    const out = await new UnwrapTrajectoriesModifier().apply(
      frames[2],
      createDefaultContext(frames[2], app, 2),
    );
    const atoms = out.get("atoms");
    expect(atoms.view("x")[0]).toBeCloseTo(-4);
    expect(atoms.view("y")[0]).toBeCloseTo(8);
    expect(atoms.view("z")[0]).toBeCloseTo(-2);
  });

  test("refuses a broken path even when the destination is valid", async () => {
    const missingCell = frameAt(2);
    missingCell.box = undefined;
    for (const [bad, error] of [
      [missingCell, /frame 1.*cell/i],
      [frameAt(2, 3), /frame 1.*atom count/i],
      [frameAt(Number.NaN), /frame 1.*coordinates/i],
    ] as const) {
      const trajectory = new Trajectory([frameAt(9), bad, frameAt(5)]);
      const mod = new UnwrapTrajectoriesModifier();
      await expect(unwrap(mod, trajectory, 2)).rejects.toThrow(error);
    }
  });

  test("follows full-width IDs through reordered rows and rejects substitutions", async () => {
    const a = 9007199254740992n;
    const b = a + 1n;
    const frames = [frameAt(9, 2), frameAt(9, 2), frameAt(6, 5)];
    frames[0].get("atoms").set("id", BigUint64Array.of(a, b));
    frames[1].get("atoms").set("id", BigUint64Array.of(b, a));
    frames[2].get("atoms").set("id", BigUint64Array.of(b, a));
    const trajectory = new Trajectory(frames);
    const mod = new UnwrapTrajectoriesModifier();
    expect(await unwrap(mod, trajectory, 2)).toEqual([-4, 15]);
    const swapped = frameAt(3, 8);
    swapped.get("atoms").set("id", BigUint64Array.of(b, 42n));
    trajectory.addFrame(swapped);
    await expect(unwrap(mod, trajectory, 3)).rejects.toThrow(
      /frame 3.*atom ID/i,
    );
  });

  test("invalidates the checkpoint when a trajectory changes or a frame is edited", async () => {
    const mod = new UnwrapTrajectoriesModifier();
    const first = new Trajectory([frameAt(9), frameAt(2)]);
    expect(await unwrap(mod, first, 1)).toEqual([12]);
    const second = new Trajectory([
      frameAt(1),
      frameAt(2),
      frameAt(4),
      frameAt(6),
    ]);
    expect(await unwrap(mod, second, 2)).toEqual([4]);
    second.replaceFrame(0, frameAt(9));
    expect(await unwrap(mod, second, 3)).toEqual([16]);
    second.dropOldestFrame();
    expect(await unwrap(mod, second, 2)).toEqual([6]);
  });

  test("keeps a split bonded chain whole and leaves other atoms independent", async () => {
    const frames = [frameAt(9, 1, 3, 1), frameAt(2, 4, 6, 2)];
    for (const frame of frames) {
      const bonds = frame.createBlock("bonds");
      bonds.set("atomi", BigUint64Array.of(0n, 1n));
      bonds.set("atomj", BigUint64Array.of(1n, 2n));
    }
    const trajectory = new Trajectory(frames);
    const mod = new UnwrapTrajectoriesModifier();
    expect(await unwrap(mod, trajectory, 1)).toEqual([12, 14, 16, 2]);
    expect(await unwrap(mod, trajectory, 0)).toEqual([9, 11, 13, 1]);
    mod.setMoleculeAware(false);
    expect(await unwrap(mod, trajectory, 1)).toEqual([12, 4, 6, 2]);
    expect(
      Array.from(frames[0].get("atoms").copy("x") as Float64Array),
    ).toEqual([9, 1, 3, 1]);
  });

  test("replays the composed cell and topology supplied by a separate source", async () => {
    const topology = frameAt(9, 1);
    topology.get("atoms").set("element", ["C", "O"]);
    const bonds = topology.createBlock("bonds");
    bonds.set("atomi", BigUint64Array.of(0n));
    bonds.set("atomj", BigUint64Array.of(1n));
    const frames = [frameAt(9, 1), frameAt(2, 4), frameAt(5, 7)];
    for (const frame of frames) frame.box = undefined;
    const trajectory = new Trajectory(frames);
    const pipeline = new ModifierPipeline();
    pipeline.addSource(new MemoryDataSource(topology));
    pipeline.addSource(new FileDataSource(trajectory));
    pipeline.addModifier(new UnwrapTrajectoriesModifier());
    const app = {
      modifierPipeline: pipeline,
      system: { trajectory },
    } as MolvisApp;
    const output = await pipeline.compute(2, app);
    expect(Array.from(output.get("atoms").copy("x") as Float64Array)).toEqual([
      15, 17,
    ]);
    expect(Array.from(output.get("atoms").copy("element") as string[])).toEqual(
      ["C", "O"],
    );
    expect(output.get("bonds").nRows).toBe(1);
    expect(output.box?.pbc()).toEqual([true, true, true]);
  });
});
