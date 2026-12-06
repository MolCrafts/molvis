/**
 * Element colours: the registry of element palettes atoms are drawn in
 * (`view.set_element_palette`) and the per-element override patches layered
 * on top of the active palette. Built-ins (`ovito`, `cpk`, `vivid`, `vesta`)
 * register through {@link registerElementPalette} like a plugin palette does.
 */
import { normalizeElement, PeriodicTable } from "../system/elements";
import { BUILT_IN_ELEMENT_TABLES, ColorMap } from "./palette";

/** A registered element palette's id: a built-in or a plugin's own. */
export type ElementPaletteId = string;

/** An element palette as plain data. */
export interface ElementPaletteDescriptor {
  readonly id: ElementPaletteId;
  readonly label: string;
  /** Element symbol → `#rrggbb`. Symbols are normalised (`"zr"` → `"Zr"`). */
  readonly colors: Readonly<Record<string, string>>;
  /** `#rrggbb` for every element `colors` does not list. */
  readonly fallback: string;
}

/** A registered element palette: its colours as an element lookup. */
export interface ElementPalette {
  readonly id: ElementPaletteId;
  readonly label: string;
  readonly colorMap: ColorMap;
}

/** Per-element colour overrides, `{ "Zr": "#3b8fc4" }` (`#rrggbb`). */
export type ElementColors = Readonly<Record<string, string>>;

/**
 * A patch to the overrides: a `#rrggbb` colour sets an element's colour,
 * `null` drops its override (back to the palette's colour).
 */
export type ElementColorsPatch = Readonly<Record<string, string | null>>;

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

/**
 * Validate an override patch from untrusted input (RPC, saved project,
 * panel). Element symbols are normalised (`"zr"` → `"Zr"`), colours
 * lower-cased. Throws on the first invalid entry, naming it, so a bad patch
 * changes nothing.
 */
export function parseElementColorsPatch(value: unknown): ElementColorsPatch {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(
      `element colors must be an object like {"Zr": "#3b8fc4"}; got ${JSON.stringify(value)}`,
    );
  }
  const patch: Record<string, string | null> = {};
  for (const [key, color] of Object.entries(value)) {
    const element = normalizeElement(key.trim());
    if (!PeriodicTable[element]) {
      throw new Error(`unknown element ${JSON.stringify(key)}`);
    }
    if (color === null) {
      patch[element] = null;
      continue;
    }
    if (typeof color !== "string" || !HEX_COLOR.test(color.trim())) {
      throw new Error(
        `color for ${element} must be #rrggbb or null; got ${JSON.stringify(color)}`,
      );
    }
    patch[element] = color.trim().toLowerCase();
  }
  return patch;
}

const PALETTES = new Map<ElementPaletteId, ElementPalette>();

function paletteColorMap(descriptor: ElementPaletteDescriptor): ColorMap {
  const { id, colors, fallback } = descriptor;
  const parsed = parseElementColorsPatch(colors);
  const record: Record<string, string> = {};
  for (const [element, color] of Object.entries(parsed)) {
    if (color === null)
      throw new Error(`Element palette '${id}' color for ${element} is null`);
    record[element] = color;
  }
  if (typeof fallback !== "string" || !HEX_COLOR.test(fallback))
    throw new Error(
      `Element palette '${id}' fallback must be #rrggbb; got ${JSON.stringify(fallback)}`,
    );
  return ColorMap.fromLookup(id, record, fallback);
}

/**
 * Add an element palette to the catalog `view.set_element_palette` and the
 * View tab read. A second palette under one id is refused.
 * @returns A disposer that removes this registration (a no-op once removed).
 */
export function registerElementPalette(
  descriptor: ElementPaletteDescriptor,
): () => void {
  const { id, label } = descriptor;
  if (typeof id !== "string" || id.trim() === "")
    throw new Error("Element palette id must be a non-empty string");
  if (typeof label !== "string")
    throw new Error(`Element palette '${id}' label must be a string`);
  if (PALETTES.has(id))
    throw new Error(`Element palette '${id}' is already registered`);
  const palette: ElementPalette = Object.freeze({
    id,
    label,
    colorMap: paletteColorMap(descriptor),
  });
  PALETTES.set(id, palette);
  return () => {
    if (PALETTES.get(id) === palette) PALETTES.delete(id);
  };
}

/** Every registered element palette, built-ins first. */
export function listElementPalettes(): readonly ElementPalette[] {
  return [...PALETTES.values()];
}

/** The registered element palette `id`; throws naming the registered ids. */
export function findElementPalette(id: ElementPaletteId): ElementPalette {
  const palette = PALETTES.get(id);
  if (!palette)
    throw new Error(
      `Unknown element palette '${id}'; registered: ${[...PALETTES.keys()].join(", ")}`,
    );
  return palette;
}

for (const [id, label] of [
  ["ovito", "OVITO"],
  ["cpk", "CPK"],
  ["vivid", "Vivid"],
  ["vesta", "VESTA"],
] as const)
  registerElementPalette({ id, label, ...BUILT_IN_ELEMENT_TABLES[id] });
