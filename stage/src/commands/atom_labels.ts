import type { MolvisApp } from "../app";
import {
  type AtomLabelOptions,
  type AtomLabelResult,
  AtomLabels,
} from "../artist/atom_labels";
import { Command } from "./base";

export class SetAtomLabelsCommand extends Command<AtomLabelResult> {
  private readonly next: AtomLabels;
  private readonly previous: AtomLabels;

  constructor(app: MolvisApp, options: AtomLabelOptions) {
    super(app);
    this.next = new AtomLabels(options);
    this.previous = app.artist.atomLabels;
  }

  do(): AtomLabelResult {
    const result = this.app.artist.setAtomLabels(this.next);
    this.app.world.renderOnce();
    return result;
  }

  undo(): void {
    // Undo can land on a different frame where the old column is absent.
    this.app.artist.setAtomLabels(this.previous, false);
    this.app.world.renderOnce();
  }
}
