import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, test } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import { SmoothTrajectoryModifier } from "../../src/modifiers/SmoothTrajectoryModifier";
import { createDefaultContext } from "../../src/pipeline/types";
import { System } from "../../src/system";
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
  for (const mode of ["display", "reference", "read failure"]) {
    test(`wide streamed smoothing keeps the active box readable during ${mode}`, async () => {
      const trajectory = Trajectory.fromAsyncProvider({
        length: 41,
        async get(index) {
          if (mode === "read failure" && index === 20) {
            throw new Error("unreadable neighbor");
          }
          const input = frameAt(index);
          if (index === 0) {
            input.box = new Box(
              Cell.lengths(Float64Array.of(10, 10, 10)),
              new Float64Array(3),
              [true, false, true],
            );
          }
          return input;
        },
      });
      const system = new System();
      await system.setTrajectory(trajectory);
      expect(system.box?.pbc()).toEqual([true, false, true]);
      const index = mode === "reference" ? 30 : 0;
      const input = await trajectory.frame(index);
      const ctx = createDefaultContext(input, { system } as MolvisApp, index);
      ctx.isReference = mode === "reference";
      const mod = new SmoothTrajectoryModifier();
      mod.setWindowHalf(mode === "reference" ? 10 : 20);
      if (mode === "read failure") {
        await expect(mod.apply(input, ctx)).rejects.toThrow(
          "unreadable neighbor",
        );
      } else {
        const out = await mod.apply(input, ctx);
        expect(out.get("atoms").view("x")[0]).toBe(index === 0 ? 10 : 30);
      }
      expect(trajectory.currentIndex).toBe(0);
      expect(system.box?.pbc()).toEqual([true, false, true]);
    });
  }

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
