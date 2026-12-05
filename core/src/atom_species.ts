import { normalizeElement, PeriodicTableElements } from "./elements";
import type { Block } from "./molrs";

/** Atomic number by element symbol. */
const ATOMIC_NUMBER = new Map(
  PeriodicTableElements.map((element) => [
    element.symbol,
    element.atomicNumber,
  ]),
);

/** Render-facing species lookup. Atomic numbers take precedence over raw symbols. */
export class AtomSpecies {
  constructor(private readonly block: Block) {}
  has(): boolean {
    const block = this.block;
    return (
      block.has("atomic_number") ||
      (block.has("element") && block.dtype("element") === "string")
    );
  }

  /** Symbols for labels, palettes and radii; never modifies the source block. */
  symbols(): string[] {
    const block = this.block;
    if (!block.has("atomic_number")) {
      return block.has("element")
        ? Array.from(block.copy("element") as string[])
        : [];
    }
    if (block.dtype("atomic_number") !== "u64") {
      throw new TypeError("atoms.atomic_number must be u64");
    }
    return Array.from(
      block.copy("atomic_number") as BigUint64Array,
      (value) => {
        if (value === 0n) return "*";
        const element =
          value <= 118n ? PeriodicTableElements[Number(value) - 1] : undefined;
        if (!element) throw new RangeError(`Invalid atomic number ${value}`);
        return element.symbol;
      },
    );
  }

  /**
   * Atomic numbers, as molrs reads species: `atomic_number` when present,
   * else the `element` symbols (any case). `0` is the wildcard `"*"` and an
   * unknown symbol alike.
   */
  atomicNumbers(): number[] {
    const block = this.block;
    if (block.has("atomic_number")) {
      return Array.from(
        block.copy("atomic_number") as BigUint64Array,
        (value) => Number(value),
      );
    }
    return this.symbols().map(
      (symbol) => ATOMIC_NUMBER.get(normalizeElement(symbol)) ?? 0,
    );
  }
}
