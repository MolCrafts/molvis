import type { MolvisApp } from "../app";
import { Command } from "./base";

/** Group reversible commands into one history entry, e.g. an atom and its bond. */
export class CompositeCommand extends Command<void> {
  constructor(
    app: MolvisApp,
    private readonly commands: readonly Command[],
  ) {
    super(app);
  }

  do(): Promise<void> {
    return this.run("do");
  }

  async undo(): Promise<Command> {
    await this.run("undo");
    return this;
  }

  private async run(action: "do" | "undo"): Promise<void> {
    const step = action === "do" ? 1 : -1;
    const first = action === "do" ? 0 : this.commands.length - 1;
    let index = first;
    try {
      for (; index >= 0 && index < this.commands.length; index += step) {
        await this.commands[index][action]();
      }
    } catch (error) {
      // The failing child owns its own failure. Retrace only completed steps,
      // reapplying them in forward order if the failure was during undo.
      const reverse = action === "do" ? "undo" : "do";
      const errors = [error];
      while (index !== first) {
        index -= step;
        try {
          await this.commands[index][reverse]();
        } catch (recovery) {
          errors.push(recovery);
        }
      }
      if (errors.length > 1) {
        throw new AggregateError(
          errors,
          `Composite ${action} and recovery failed`,
        );
      }
      throw error;
    }
  }
}
