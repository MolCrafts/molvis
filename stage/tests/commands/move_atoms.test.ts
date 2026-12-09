import { CommandManager } from "@molcrafts/molvis-core/command";
import { describe, expect, it } from "@rstest/core";
import { MoveAtomsCommand } from "../../src/commands/move_atoms";
import type {
  EditPoolPositions,
  ScenePaintTick,
} from "../../src/edit_pool_positions";

describe("a finished drag is one undo step", () => {
  it("undoes to the start positions and redoes to the end", async () => {
    const at = new Map<number, number>([[3, 5]]);
    const positions = {
      writeAtom: (id: number, x: number) => at.set(id, x),
      refreshBondsAround: () => {},
    } as unknown as EditPoolPositions;
    const paint = { flush: () => {} } as unknown as ScenePaintTick;
    const history = new CommandManager({ events: { emit() {} } });
    await history.execute(
      new MoveAtomsCommand(
        positions,
        paint,
        new Map([[3, { x: 1, y: 0, z: 0 }]]),
        new Map([[3, { x: 5, y: 0, z: 0 }]]),
      ),
    );
    await history.undo();
    expect(at.get(3)).toBe(1);
    await history.redo();
    expect(at.get(3)).toBe(5);
  });

  it("records nothing for a drag that ended where it began", async () => {
    const history = new CommandManager({ events: { emit() {} } });
    const still = new Map([[0, { x: 1, y: 2, z: 3 }]]);
    await history.execute(
      new MoveAtomsCommand(
        {
          writeAtom() {},
          refreshBondsAround() {},
        } as unknown as EditPoolPositions,
        { flush() {} } as unknown as ScenePaintTick,
        still,
        new Map(still),
      ),
    );
    expect(history.canUndo()).toBe(false);
  });
});
