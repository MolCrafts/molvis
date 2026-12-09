import { Block, Box, Cell, Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import {
  commitSceneBox,
  restoreCommittedSceneBox,
  SetSceneBoxCommand,
} from "../../src/commands/scene_box";
import { DrawBoxModifier } from "../../src/pipeline/draw_box";
import type { PipelineContext } from "../../src/pipeline/types";
import { System } from "../../src/system";
import { Trajectory } from "../../src/system/trajectory";

function cube(edge: number): Box {
  return new Box(
    Cell.lengths(new Float64Array([edge, edge, edge])),
    new Float64Array(3),
    [true, true, true],
  );
}

function boxedFrame(edge?: number): Frame {
  const frame = new Frame();
  const atoms = new Block();
  atoms.set("element", ["Li"]);
  atoms.set("x", new Float64Array([1]));
  atoms.set("y", new Float64Array([1]));
  atoms.set("z", new Float64Array([1]));
  frame.set("atoms", atoms);
  if (edge !== undefined) frame.box = cube(edge);
  return frame;
}

function edgeOf(box: Box | undefined): number | null {
  if (!box) return null;
  const lengths = box.lengths();
  try {
    return lengths.toCopy()[0];
  } finally {
    lengths.free();
  }
}

function headEdge(system: System): number | null {
  const box = system.frame.box;
  try {
    return edgeOf(box);
  } finally {
    box?.free();
  }
}

interface Drawn {
  edge: number | null;
  color?: string;
  thicknessScale?: number;
}

/** App with a real System (HEAD), an optional cell step and a box recorder. */
function sceneApp(cell?: DrawBoxModifier, headEdgeValue?: number) {
  const system = new System();
  system.trajectory = new Trajectory([boxedFrame(headEdgeValue)]);
  const drawn: Drawn[] = [];
  const styleManager = { getShowBox: () => true };
  const artist = {
    drawBox(
      box: Box | undefined,
      options?: { thicknessScale?: number; color?: string },
    ) {
      drawn.push({ edge: edgeOf(box), ...options });
    },
  };
  const app = {
    system,
    modifierPipeline: { modifiers: () => (cell ? [cell] : []) },
    styleManager,
    artist,
    primary: { system, artist, services: { styleManager } },
  } as unknown as MolvisApp;
  return { app, system, drawn };
}

function context(
  app: MolvisApp,
  changeKind: "full" | "position",
): PipelineContext {
  return { object: app.primary, changeKind } as unknown as PipelineContext;
}

describe("discard after a scene-cell change", () => {
  it("puts back the committed cell a boxed placement replaced", () => {
    const { app, system } = sceneApp(undefined, 8);
    const placed = cube(12);
    new SetSceneBoxCommand(app, placed).do();
    placed.free();
    expect(headEdge(system)).toBe(12);

    expect(restoreCommittedSceneBox(app)).toBe(true);
    expect(headEdge(system)).toBe(8);
  });

  it("removes a cell placed into a scene that had none", () => {
    const { app, system } = sceneApp();
    const placed = cube(10);
    new SetSceneBoxCommand(app, placed).do();
    placed.free();
    new SetSceneBoxCommand(app, cube(11)).do();

    restoreCommittedSceneBox(app);
    expect(headEdge(system)).toBeNull();
  });

  it("keeps a committed cell, and restores it after a later undo", () => {
    const { app, system } = sceneApp(undefined, 8);
    const command = new SetSceneBoxCommand(app, cube(12));
    command.do();
    commitSceneBox(app);
    expect(restoreCommittedSceneBox(app)).toBe(false);
    expect(headEdge(system)).toBe(12);

    // Undo after the commit is itself an uncommitted change.
    command.undo();
    expect(headEdge(system)).toBe(8);
    restoreCommittedSceneBox(app);
    expect(headEdge(system)).toBe(12);
  });

  it("does not write a stale cell into a scene loaded since", () => {
    const { app, system } = sceneApp(undefined, 8);
    new SetSceneBoxCommand(app, cube(12)).do();
    system.trajectory = new Trajectory([boxedFrame(20)]);

    expect(restoreCommittedSceneBox(app)).toBe(false);
    expect(headEdge(system)).toBe(20);
  });
});

describe("scene cell drawn outside a pipeline run", () => {
  it("keeps the Simulation cell's colour and thickness", () => {
    const cell = new DrawBoxModifier();
    cell.color = "#ff0000";
    cell.thicknessScale = 2;
    const { app, drawn } = sceneApp(cell, 8);
    const command = new SetSceneBoxCommand(app, cube(12));
    command.do();
    command.undo();

    expect(drawn).toEqual([
      { edge: 12, color: "#ff0000", thicknessScale: 2 },
      { edge: 8, color: "#ff0000", thicknessScale: 2 },
    ]);
  });

  it("a position-only run redraws its cell over one the command drew", () => {
    const cell = new DrawBoxModifier();
    const { app, drawn } = sceneApp(cell, 8);
    const frame = boxedFrame(8);
    cell.apply(frame, context(app, "full"));
    new SetSceneBoxCommand(app, cube(12)).do();
    expect(drawn.at(-1)?.edge).toBe(12);

    // The run's cell (8) is not the one on screen (12): it must redraw.
    cell.apply(frame, context(app, "position"));
    expect(drawn.at(-1)?.edge).toBe(8);
    expect(drawn).toHaveLength(3);
  });

  it("a position-only run still skips the cell already on screen", () => {
    const cell = new DrawBoxModifier();
    const { app, drawn } = sceneApp(cell, 8);
    const command = new SetSceneBoxCommand(app, cube(12));
    command.do();
    command.undo();
    const count = drawn.length;
    cell.apply(boxedFrame(8), context(app, "position"));
    expect(drawn).toHaveLength(count);
  });
});
