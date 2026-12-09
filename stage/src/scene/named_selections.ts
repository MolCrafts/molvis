import { type Frame, Selection } from "@molcrafts/molvis-core/molrs";
import { rowsOfIdentities } from "../pipeline/atom_identity";
import { SelectionMask } from "../pipeline/types";

/** What a named selection selects. */
export type SelectionDefinition =
  /** molrs selection language; may refer to earlier selections by `$name`. */
  | { readonly kind: "expression"; readonly expression: string }
  /** Atom identities (`id`, else source row; see `pipeline/atom_identity`). */
  | { readonly kind: "atoms"; readonly atoms: readonly number[] };

export interface NamedSelection {
  readonly id: string;
  /** `$name` in an expression refers to this selection. */
  readonly name: string;
  readonly definition: SelectionDefinition;
}

/** A `$name` reference names an identifier. */
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const REFERENCE = /\$([A-Za-z_][A-Za-z0-9_]*)/g;

/** Names `expression` refers to by `$name`. */
export function referencedNames(expression: string): string[] {
  return [...expression.matchAll(REFERENCE)].map((m) => m[1]);
}

/** `expression` with every `$from` reference renamed to `$to`. */
export function renameReference(
  expression: string,
  from: string,
  to: string,
): string {
  return expression.replace(REFERENCE, (whole, name: string) =>
    name === from ? `$${to}` : whole,
  );
}

function isDefinition(value: unknown): value is SelectionDefinition {
  if (typeof value !== "object" || value === null) return false;
  const v = value as Record<string, unknown>;
  if (v.kind === "expression") return typeof v.expression === "string";
  if (v.kind === "atoms") {
    return (
      Array.isArray(v.atoms) &&
      v.atoms.every((id) => Number.isInteger(id) && id >= 0)
    );
  }
  return false;
}

/**
 * An object's named selections, in creation order. A selection may refer
 * only to selections made before it, so evaluating in order resolves every
 * reference and no cycle can form.
 */
export class NamedSelections {
  private entries: readonly NamedSelection[] = [];
  private nextSerial = 1;
  private _revision = 0;

  /** Bumped on every change; what a cached `$name` evaluation keys on. */
  get revision(): number {
    return this._revision;
  }

  list(): readonly NamedSelection[] {
    return this.entries;
  }

  get(id: string): NamedSelection | undefined {
    return this.entries.find((s) => s.id === id);
  }

  byName(name: string): NamedSelection | undefined {
    return this.entries.find((s) => s.name === name);
  }

  /**
   * Add a selection. Throws when the name is not an identifier or is taken,
   * an expression does not parse, or it refers to an unknown name.
   */
  create(name: string, definition: SelectionDefinition): NamedSelection {
    this.checkName(name);
    this.checkDefinition(definition, this.entries);
    const selection: NamedSelection = {
      id: `selection-${this.nextSerial++}`,
      name,
      definition,
    };
    this.entries = [...this.entries, selection];
    this._revision += 1;
    return selection;
  }

  /** Rename a selection and every `$reference` to it. */
  rename(id: string, name: string): NamedSelection {
    const current = this.require(id);
    if (current.name === name) return current;
    this.checkName(name);
    const from = current.name;
    this.entries = this.entries.map((s) => {
      if (s.id === id) return { ...s, name };
      if (s.definition.kind !== "expression") return s;
      const expression = renameReference(s.definition.expression, from, name);
      return expression === s.definition.expression
        ? s
        : { ...s, definition: { kind: "expression", expression } };
    });
    this._revision += 1;
    return this.require(id);
  }

  /** Drop a selection. Throws while another selection refers to it. */
  remove(id: string): boolean {
    const target = this.get(id);
    if (!target) return false;
    const users = this.entries.filter(
      (s) =>
        s.definition.kind === "expression" &&
        referencedNames(s.definition.expression).includes(target.name),
    );
    if (users.length > 0) {
      throw new Error(
        `Selection ${target.name} is used by ${users.map((s) => s.name).join(", ")}`,
      );
    }
    this.entries = this.entries.filter((s) => s.id !== id);
    this._revision += 1;
    return true;
  }

  /** Every selection's atoms in `frame`, by name. */
  masks(frame: Frame): Map<string, SelectionMask> {
    const masks = new Map<string, SelectionMask>();
    const count = frame.has("atoms") ? frame.get("atoms").nRows : 0;
    for (const { name, definition } of this.entries) {
      masks.set(
        name,
        definition.kind === "expression"
          ? SelectionMask.byExpression(frame, definition.expression, masks)
          : SelectionMask.fromIndices(
              count,
              count > 0
                ? rowsOfIdentities(frame.get("atoms"), definition.atoms)
                : [],
            ),
      );
    }
    return masks;
  }

  /**
   * What `$name` means to an expression a pipeline step evaluates on
   * `frame`: these selections over that very frame (rows an upstream
   * delete shifted included), then the masks the pass's own steps produced,
   * which win on a shared name.
   */
  namesFor(
    frame: Frame,
    pass: ReadonlyMap<string, SelectionMask>,
  ): Map<string, SelectionMask> {
    const names = this.masks(frame);
    for (const [name, mask] of pass) names.set(name, mask);
    return names;
  }

  /** The JSON-safe form a project stores. */
  toSaved(): NamedSelection[] {
    return this.entries.map((s) => ({ ...s }));
  }

  /** Replace every selection with a saved form; validates it whole first. */
  restore(saved: unknown): void {
    if (!Array.isArray(saved)) {
      throw new Error("Saved named selections must be a list of selections");
    }
    const restored: NamedSelection[] = [];
    for (const item of saved) {
      const v = item as Record<string, unknown>;
      if (
        typeof v?.id !== "string" ||
        typeof v.name !== "string" ||
        !NAME.test(v.name) ||
        restored.some((s) => s.name === v.name) ||
        !isDefinition(v.definition)
      ) {
        throw new Error(
          `Saved named selections hold an invalid entry: ${JSON.stringify(item)}`,
        );
      }
      this.checkDefinition(v.definition, restored);
      restored.push({ id: v.id, name: v.name, definition: v.definition });
    }
    this.entries = restored;
    this._revision += 1;
    this.nextSerial = restored.length + 1;
    while (this.entries.some((s) => s.id === `selection-${this.nextSerial}`)) {
      this.nextSerial += 1;
    }
  }

  private require(id: string): NamedSelection {
    const selection = this.get(id);
    if (!selection) throw new Error(`No named selection ${id}`);
    return selection;
  }

  private checkName(name: string): void {
    if (!NAME.test(name)) {
      throw new Error(
        `Selection name "${name}" must be a letter or _ followed by letters, digits or _`,
      );
    }
    if (this.byName(name)) {
      throw new Error(`A selection named ${name} already exists`);
    }
  }

  /** Parse an expression and resolve its references among `earlier`. */
  private checkDefinition(
    definition: SelectionDefinition,
    earlier: readonly NamedSelection[],
  ): void {
    if (definition.kind !== "expression") return;
    new Selection(definition.expression).free();
    for (const name of referencedNames(definition.expression)) {
      if (!earlier.some((s) => s.name === name)) {
        throw new Error(
          `Expression "${definition.expression}" refers to unknown selection $${name}`,
        );
      }
    }
  }
}
