/**
 * Categorical coloring strategies and the registry of categorical themes
 * (`view.set_theme`). Built-ins: `tab10` (a {@link CycleStrategy} over the
 * Tableau 10 swatches) and `ovito` ({@link OvitoStrategy}); plugins add
 * themes as a plain colour list through {@link registerCategoricalTheme}.
 *
 * Strategies are stateless assignment algorithms that map keys to uppercase
 * sRGB `#RRGGBB` hex.
 */
import { normalizeElement } from "../system/elements";
import { compareNaturalKeys, stableStringHash } from "./palette_keys";

/** OVITO numeric type colors, 0-based (`abs(id) % 9`). Type 1 is salmon. */
export const OVITO_TYPE_COLORS = [
  "#F7F7F7",
  "#FF6666",
  "#6666FF",
  "#FFFF00",
  "#FF66FF",
  "#66FF33",
  "#CCFFB3",
  "#B300FF",
  "#33FFFF",
] as const;

let defaultElementHex: Readonly<Record<string, string>> = {};

/** Bind the 118-element OVITO CPK table after palette init (avoids a cycle). */
export function bindOvitoElementHex(
  table: Readonly<Record<string, string>>,
): void {
  defaultElementHex = table;
}

const TAB10_COLORS = [
  "#4E79A7",
  "#F28E2B",
  "#E15759",
  "#76B7B2",
  "#59A14F",
  "#EDC948",
  "#B07AA1",
  "#FF9DA7",
  "#9C755F",
  "#BAB0AC",
] as const;

/**
 * @description Contract for a product categorical theme: assign one hex
 * colour per key, or one colour at a numeric ordinal.
 */
export interface CategoricalColorStrategy {
  colorForKeys(
    keys: Iterable<string>,
    numericIds?: ReadonlyMap<string, number>,
  ): Map<string, string>;
  colorAt(key: string, numericId?: number): string;
}

/**
 * @description Cycle through a swatch list (Tableau 10 by default).
 * `colorForKeys` sorts unique keys with {@link compareNaturalKeys} then walks
 * the swatches; `colorAt` is the ordinal primitive (`numericId % n`) and
 * ignores `key`.
 *
 * @example
 * ```ts
 * const theme = new CycleStrategy();
 * theme.colorForKeys(["opls_10", "opls_2", "opls_1"]).get("opls_1");
 * // "#4E79A7"
 * ```
 */
export class CycleStrategy implements CategoricalColorStrategy {
  /** @param colors - Uppercase `#RRGGBB` swatches, at least one. */
  public constructor(
    private readonly colors: readonly string[] = TAB10_COLORS,
  ) {}

  /**
   * @description Map each distinct key to a swatch.
   * @param keys - Category keys; order does not affect the mapping.
   * @param _numericIds - Ignored; the cycle is sort-order, not type-id.
   * @returns New `Map` of key → uppercase `#RRGGBB`.
   */
  public colorForKeys(
    keys: Iterable<string>,
    _numericIds?: ReadonlyMap<string, number>,
  ): Map<string, string> {
    const unique = Array.from(new Set(keys));
    unique.sort(compareNaturalKeys);
    const out = new Map<string, string>();
    for (let i = 0; i < unique.length; i++) {
      out.set(unique[i], this.colors[i % this.colors.length]);
    }
    return out;
  }

  /**
   * @description Swatch at a numeric ordinal.
   * @param _key - Unused.
   * @param numericId - 0-based ordinal; defaults to 0. Negative values use abs.
   * @returns Uppercase `#RRGGBB`.
   */
  public colorAt(_key: string, numericId?: number): string {
    const id = Number.isInteger(numericId) ? Math.abs(numericId as number) : 0;
    return this.colors[id % this.colors.length];
  }
}

function isOwnHex(
  table: Readonly<Record<string, string>>,
  symbol: string,
): string | undefined {
  return Object.hasOwn(table, symbol) ? table[symbol] : undefined;
}

/**
 * @description OVITO particle-type colours. Tries (1) strip-to-element CPK,
 * (2) whole-string integer `abs(id) % 9`, (3) optional `numericId`,
 * (4) {@link stableStringHash} `% 9`. Type `"1"` is always salmon `#FF6666`.
 *
 * @example
 * ```ts
 * const theme = new OvitoStrategy();
 * theme.colorAt("1");   // "#FF6666"
 * theme.colorAt("Si1"); // "#F0C8A0"
 * ```
 */
export class OvitoStrategy implements CategoricalColorStrategy {
  private readonly injected?: Readonly<Record<string, string>>;

  /**
   * @param elementHexBySymbol - Optional element → hex table for tests.
   *   Defaults to the bound OVITO CPK table (set when palette.ts loads).
   */
  public constructor(elementHexBySymbol?: Readonly<Record<string, string>>) {
    this.injected = elementHexBySymbol;
  }

  private get elements(): Readonly<Record<string, string>> {
    return this.injected ?? defaultElementHex;
  }

  /**
   * @description Independent per-key assignment (no sort).
   * @param keys - Category keys.
   * @param numericIds - Optional type-id override for non-integer names.
   * @returns New `Map` of key → uppercase `#RRGGBB`.
   */
  public colorForKeys(
    keys: Iterable<string>,
    numericIds?: ReadonlyMap<string, number>,
  ): Map<string, string> {
    const out = new Map<string, string>();
    for (const key of new Set(keys)) {
      out.set(key, this.colorAt(key, numericIds?.get(key)));
    }
    return out;
  }

  /**
   * @description Resolve one key by the OVITO strip / id / hash ladder.
   * @param key - Type name (element, integer id, or force-field label).
   * @param numericId - Used only when `key` is not an element or integer.
   * @returns Uppercase `#RRGGBB`.
   */
  public colorAt(key: string, numericId?: number): string {
    const current = key.trim();
    const fromElement = this.hexForElementName(current);
    if (fromElement) return fromElement;

    if (/^[+-]?\d+$/.test(current)) {
      return OVITO_TYPE_COLORS[Math.abs(Number.parseInt(current, 10)) % 9];
    }
    if (Number.isInteger(numericId)) {
      return OVITO_TYPE_COLORS[Math.abs(numericId as number) % 9];
    }
    return OVITO_TYPE_COLORS[stableStringHash(current) % 9];
  }

  private hexForElementName(name: string): string | undefined {
    const exact = isOwnHex(this.elements, normalizeElement(name));
    if (exact) return exact;
    if (name.length < 2 || name.length > 5) return undefined;

    const hasDigit = /\d/.test(name);
    let current = name;
    while (current.length >= 2) {
      const stripped = current.slice(-1);
      current = current.slice(0, -1);
      const symbol = normalizeElement(current);
      const hex = isOwnHex(this.elements, symbol);
      if (!hex) continue;
      if (symbol.length >= 2) return hex;
      // One-letter symbols (H, C, W, …) only after a non-letter peel or a
      // digit in the original name — otherwise "water" becomes tungsten.
      if (hasDigit || !/[a-zA-Z]/.test(stripped)) return hex;
    }
    return undefined;
  }
}

/** A registered categorical theme's id: a built-in or a plugin's own. */
export type CategoricalThemeId = string;

/**
 * A categorical theme as registered: a plain swatch list cycled in key order
 * (plugin themes, `tab10`), or an assignment strategy of its own (`ovito`).
 */
export type CategoricalThemeDescriptor = {
  readonly id: CategoricalThemeId;
  readonly label: string;
} & (
  | { readonly colors: readonly string[] }
  | { readonly strategy: CategoricalColorStrategy }
);

/** A registered categorical theme. */
export interface CategoricalTheme {
  readonly id: CategoricalThemeId;
  readonly label: string;
  readonly strategy: CategoricalColorStrategy;
}

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;
const THEMES = new Map<CategoricalThemeId, CategoricalTheme>();

function themeStrategy(
  descriptor: CategoricalThemeDescriptor,
): CategoricalColorStrategy {
  if ("strategy" in descriptor) return descriptor.strategy;
  const { colors } = descriptor;
  if (!Array.isArray(colors) || colors.length === 0)
    throw new Error(
      `Categorical theme '${descriptor.id}' colors must be a non-empty list`,
    );
  for (const color of colors)
    if (typeof color !== "string" || !HEX_COLOR.test(color))
      throw new Error(
        `Categorical theme '${descriptor.id}' colors must be #rrggbb; got ${JSON.stringify(color)}`,
      );
  return new CycleStrategy(colors.map((color) => color.toUpperCase()));
}

/**
 * Add a categorical theme to the catalog `view.set_theme` and the View tab
 * read. A second theme under one id is refused.
 * @returns A disposer that removes this registration (a no-op once removed).
 */
export function registerCategoricalTheme(
  descriptor: CategoricalThemeDescriptor,
): () => void {
  const { id, label } = descriptor;
  if (typeof id !== "string" || id.trim() === "")
    throw new Error("Categorical theme id must be a non-empty string");
  if (typeof label !== "string")
    throw new Error(`Categorical theme '${id}' label must be a string`);
  if (THEMES.has(id))
    throw new Error(`Categorical theme '${id}' is already registered`);
  const theme: CategoricalTheme = Object.freeze({
    id,
    label,
    strategy: themeStrategy(descriptor),
  });
  THEMES.set(id, theme);
  return () => {
    if (THEMES.get(id) === theme) THEMES.delete(id);
  };
}

/** Every registered categorical theme, built-ins first. */
export function listCategoricalThemes(): readonly CategoricalTheme[] {
  return [...THEMES.values()];
}

/** The registered categorical theme `id`; throws naming the registered ids. */
export function findCategoricalTheme(id: CategoricalThemeId): CategoricalTheme {
  const theme = THEMES.get(id);
  if (!theme)
    throw new Error(
      `Unknown categorical theme '${id}'; registered: ${[...THEMES.keys()].join(", ")}`,
    );
  return theme;
}

registerCategoricalTheme({ id: "tab10", label: "Tab10", colors: TAB10_COLORS });
registerCategoricalTheme({
  id: "ovito",
  label: "OVITO",
  strategy: new OvitoStrategy(),
});
