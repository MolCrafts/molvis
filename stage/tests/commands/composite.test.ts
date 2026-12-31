import { describe, expect, it } from "@rstest/core";
import type { MolvisApp } from "../../src/app";
import { Command } from "../../src/commands/base";
import { CompositeCommand } from "../../src/commands/composite";
import { CommandManager } from "../../src/commands/manager";
import { EventEmitter, type MolvisEventMap } from "../../src/events";

class Step extends Command<void> {
  failDo?: Error;
  failUndo?: Error;

  constructor(
    app: MolvisApp,
    private name: string,
    private calls: string[],
  ) {
    super(app);
  }

  do() {
    this.calls.push(`+${this.name}`);
    if (this.failDo) throw this.failDo;
  }

  async undo() {
    await Promise.resolve();
    this.calls.push(`-${this.name}`);
    if (this.failUndo) throw this.failUndo;
  }
}

function setup() {
  const events = new EventEmitter<MolvisEventMap>();
  const app = { events } as MolvisApp;
  const history = new CommandManager(app);
  const calls: string[] = [];
  const steps = ["a", "b", "c"].map((name) => new Step(app, name, calls));
  const command = new CompositeCommand(app, steps);
  return { history, calls, steps, command };
}

describe("CompositeCommand", () => {
  it("unwinds only completed children in reverse order on a throw", async () => {
    const { history, calls, steps, command } = setup();
    steps[2].failDo = new Error("create failed");
    await expect(history.execute(command)).rejects.toBe(steps[2].failDo);
    expect(calls).toEqual(["+a", "+b", "+c", "-b", "-a"]);
    expect(history.canUndo()).toBe(false);
  });

  it("replays reversed children in forward order after a rejected undo and allows retry", async () => {
    const { history, calls, steps, command } = setup();
    await history.execute(command);
    steps[0].failUndo = new Error("undo failed");
    await expect(history.undo()).rejects.toBe(steps[0].failUndo);
    expect(calls).toEqual(["+a", "+b", "+c", "-c", "-b", "-a", "+b", "+c"]);
    expect(history.canUndo()).toBe(true);
    expect(history.canRedo()).toBe(false);

    calls.length = 0;
    steps[0].failUndo = undefined;
    expect(await history.undo()).toBe(true);
    expect(await history.redo()).toBe(true);
    expect(calls).toEqual(["-c", "-b", "-a", "+a", "+b", "+c"]);
  });

  it("continues recovery and reports both errors if a reversal also fails", async () => {
    const { calls, steps, command } = setup();
    steps[2].failDo = new Error("create failed");
    steps[1].failUndo = new Error("reversal failed");
    await expect(command.do()).rejects.toMatchObject({
      errors: [steps[2].failDo, steps[1].failUndo],
    });
    expect(calls).toEqual(["+a", "+b", "+c", "-b", "-a"]);
  });
});
