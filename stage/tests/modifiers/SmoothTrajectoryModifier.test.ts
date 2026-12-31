import { Block, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { SmoothTrajectoryModifier } from "../../src/modifiers/SmoothTrajectoryModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import { Trajectory } from "../../src/system/trajectory";

function frameAt(x: number): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("x", new Float64Array([x]));
  atoms.set("y", new Float64Array([0]));
  atoms.set("z", new Float64Array([0]));
  atoms.set("element", ["C"]);
  frame.set("atoms", atoms);
  return frame;
}

describe("SmoothTrajectoryModifier", () => {
  test("averages neighboring frames", async () => {
    const frames = [frameAt(0), frameAt(3), frameAt(6)];
    const traj = new Trajectory(frames);
    const app = {
      system: { trajectory: traj },
    } as unknown as MolvisApp;

    const mod = new SmoothTrajectoryModifier();
    mod.setWindowHalf(1);
    // center frame index 1: avg of 0,3,6 = 3
    const out = await mod.apply(
      frames[1],
      createDefaultContext(frames[1], app, 1),
    );
    expect((out.get("atoms").view("x") as Float64Array)?.[0]).toBeCloseTo(3, 5);
  });

  test("windowHalf 0 is pass-through", async () => {
    const f = frameAt(5);
    const mod = new SmoothTrajectoryModifier();
    mod.setWindowHalf(0);
    const out = await mod.apply(f, createDefaultContext(f, {} as MolvisApp, 0));
    expect((out.get("atoms").view("x") as Float64Array)?.[0]).toBeCloseTo(5, 6);
  });

  test("a failed neighbor read cannot yield a partial average", async () => {
    const first = frameAt(1);
    const trajectory = Trajectory.fromAsyncProvider({
      length: 2,
      async get(index) {
        if (index === 1) throw new Error("unreadable neighbor");
        return first;
      },
    });
    const app = { system: { trajectory } } as MolvisApp;
    const mod = new SmoothTrajectoryModifier();
    await expect(
      mod.apply(first, createDefaultContext(first, app, 0)),
    ).rejects.toThrow("unreadable neighbor");
  });
});
