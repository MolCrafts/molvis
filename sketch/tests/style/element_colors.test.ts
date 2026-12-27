import { describe, expect, it } from "@rstest/core";
import { AtomLabel } from "../../src/style/atom_label";
import {
  ELEMENT_COLORS,
  isLabeledElement,
} from "../../src/style/element_colors";
import { canvasTheme } from "../../src/style/tokens";

/** WCAG contrast ratio of two #rrggbb colors. */
function contrast(a: string, b: string): number {
  const luminance = (color: string) => {
    const [red, green, blue] = [1, 3, 5].map((at) => {
      const value = Number.parseInt(color.slice(at, at + 2), 16) / 255;
      return value <= 0.04045
        ? value / 12.92
        : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
  };
  const [low, high] = [luminance(a), luminance(b)].sort((x, y) => x - y);
  return (high + 0.05) / (low + 0.05);
}

const symbolColor = (element: string, theme: "light" | "dark") =>
  new AtomLabel({ element, x: 0, y: 0 }, { x: 0, y: 0 }, []).colorForRun(
    "element",
    canvasTheme(theme),
  );

describe("element colors", () => {
  it("every symbol reads on a dark canvas", () => {
    const { background } = canvasTheme("dark");
    for (const element of ["H", "C", "Li", ...Object.keys(ELEMENT_COLORS.dark)])
      expect(
        contrast(symbolColor(element, "dark"), background),
        element,
      ).toBeGreaterThan(4.5);
  });

  it("both themes color the same elements", () => {
    expect(Object.keys(ELEMENT_COLORS.dark)).toEqual(
      Object.keys(ELEMENT_COLORS.light),
    );
  });

  it("an element without a color takes the theme's label fill", () => {
    for (const theme of ["light", "dark"] as const)
      expect(symbolColor("H", theme)).toBe(canvasTheme(theme).labelFill);
  });

  it("isLabeledElement omits carbon by default", () => {
    expect(isLabeledElement("C", { omitCarbonLabel: true })).toBe(false);
    expect(isLabeledElement("O", { omitCarbonLabel: true })).toBe(true);
    expect(isLabeledElement("C", { omitCarbonLabel: true, charge: 1 })).toBe(
      true,
    );
  });
});
