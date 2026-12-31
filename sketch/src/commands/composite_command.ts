import { SketchCommand } from "../sketch_command";

/** Run several commands as one history entry (undo reverses in reverse order). */
export class CompositeCommand extends SketchCommand {
  private readonly commands: SketchCommand[];

  constructor(commands: SketchCommand[]) {
    super();
    this.commands = [...commands];
  }

  do(): void {
    this.run("do");
  }

  undo(): void {
    this.run("undo");
  }

  private run(action: "do" | "undo"): void {
    const first = action === "do" ? 0 : this.commands.length - 1;
    const step = action === "do" ? 1 : -1;
    let i = first;
    try {
      for (; i >= 0 && i < this.commands.length; i += step) {
        this.commands[i][action]();
      }
    } catch (error) {
      // Retrace only completed children. The throwing child owns its failure.
      const inverse = action === "do" ? "undo" : "do";
      const errors = [error];
      while (i !== first) {
        i -= step;
        try {
          this.commands[i][inverse]();
        } catch (recovery) {
          errors.push(recovery);
        }
      }
      if (errors.length === 1) throw error;
      throw new AggregateError(
        errors,
        `Sketch composite ${action} and recovery failed`,
        {
          cause: error,
        },
      );
    }
  }
}
