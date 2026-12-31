import { toRowIndex } from "@molcrafts/molvis-core";
import type { MolvisApp } from "../app";
import { atomCoordinate } from "../entity_source";
import { Command, command } from "./base";

export interface SetAttributeArgs {
  type: "atom" | "bond";
  ids: number[];
  key: string;
  value: unknown | Map<number, unknown>;
}

@command("set_attribute")
export class SetAttributeCommand extends Command<void> {
  private readonly type: "atom" | "bond";
  private readonly key: string;
  private readonly values = new Map<number, unknown>();
  private previousValues?: Map<number, unknown>;

  constructor(app: MolvisApp, { type, ids, key, value }: SetAttributeArgs) {
    super(app);
    this.type = type;
    this.key = key;
    for (const id of ids) {
      if (value instanceof Map) {
        if (value.has(id)) this.values.set(id, value.get(id));
      } else {
        this.values.set(id, value);
      }
    }
  }

  do(): void {
    this.apply(this.values);
  }

  undo(): void {
    if (this.previousValues) this.apply(this.previousValues);
  }

  private apply(values: Map<number, unknown>): void {
    const type = this.type;
    const key = this.key;
    const scene = this.app.world.sceneIndex;
    const source =
      type === "atom" ? scene.metaRegistry.atoms : scene.metaRegistry.bonds;
    const previous = this.previousValues ?? new Map<number, unknown>();

    // Resolve every target before writing, including when replaying history.
    for (const [id, value] of values) {
      const meta = source.getMeta(toRowIndex(id));
      if (!meta) throw new Error(`set_attribute: unknown ${type} id ${id}`);
      if (type === "atom" && (key === "x" || key === "y" || key === "z")) {
        values.set(id, atomCoordinate(id, key, value));
      }
      if (!this.previousValues) {
        // Frame-backed metadata (e.g. bondType) can differ from column names.
        previous.set(
          id,
          Object.hasOwn(meta, key)
            ? Reflect.get(meta, key)
            : scene.getAttribute(type, id, key),
        );
      }
    }

    for (const [id, value] of values) {
      scene.setAttribute(type, id, key, value);
    }
    this.previousValues = previous;
  }
}
