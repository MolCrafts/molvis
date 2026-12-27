/** Label colors by element symbol; the others take the theme's text color. */
export type ElementColors = Readonly<Record<string, string>>;

/**
 * Structure-formula label colors (text only — never filled balls), one set
 * for each canvas theme. The light one matches common ChemDraw / ACS 2D
 * conventions for heteroatoms; the dark one keeps its hues, bright enough to
 * read on a dark canvas.
 *
 * These are **scientific domain colors**, not product UI tokens. UI chrome /
 * selection / paper come from the canvas theme.
 */
export const ELEMENT_COLORS: Readonly<Record<"light" | "dark", ElementColors>> =
  {
    light: {
      B: "#b36b00",
      N: "#0000ee",
      O: "#ee0000",
      F: "#008000",
      P: "#ff8000",
      S: "#c0a000",
      Cl: "#008000",
      Br: "#a52a2a",
      I: "#660099",
      Si: "#8a6d3b",
    },
    dark: {
      B: "#e0a04a",
      N: "#7a9bff",
      O: "#ff6b6b",
      F: "#4fc34f",
      P: "#ff9a3c",
      S: "#dcc030",
      Cl: "#4fc34f",
      Br: "#e58a72",
      I: "#c792ff",
      Si: "#c9aa74",
    },
  };

/**
 * Whether this element is drawn as a symbol in 2D structure style.
 * Carbon is skeleton-only (bonds meet at a vertex) unless charged / selected.
 */
export function isLabeledElement(
  symbol: string,
  opts: { omitCarbonLabel: boolean; charge?: number; forceLabel?: boolean },
): boolean {
  if (opts.forceLabel) return true;
  if (opts.charge !== undefined && opts.charge !== 0) return true;
  if (symbol === "C" && opts.omitCarbonLabel) return false;
  return true;
}
