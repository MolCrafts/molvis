import { expect, it } from "@rstest/core";
import { ProjectView } from "../../src/project/view";
import { v3Project } from "./project_fixture";

/** A view as the current format stores it. */
const stored = () => v3Project().view;

it("round-trips custom values and rejects invalid material without mutating input", () => {
  const view = new ProjectView(stored());
  view.materials.atom = { shading: "lit", specular: 0.73, specularPower: 57 };
  view.background = "#12345680";
  expect(new ProjectView(JSON.parse(JSON.stringify(view)))).toEqual(view);
  const invalid = {
    ...view,
    materials: {
      ...view.materials,
      atom: { ...view.materials.atom, metalness: 1 },
    },
  };
  expect(() => new ProjectView(invalid)).toThrow(/Unknown material/);
  expect(view.materials.atom.specular).toBe(0.73);
});
it("keeps the element palette and colour overrides, refusing invalid ones", () => {
  const view = new ProjectView(stored());
  const saved = {
    ...view,
    coloring: {
      ...view.coloring,
      elementPalette: "vesta",
      elementColors: { zr: "#3B8FC4" },
    },
  };
  const restored = new ProjectView(JSON.parse(JSON.stringify(saved)));
  expect(restored.coloring.elementPalette).toBe("vesta");
  expect(restored.coloring.elementColors).toEqual({ Zr: "#3b8fc4" });
  expect(new ProjectView(JSON.parse(JSON.stringify(restored)))).toEqual(
    restored,
  );
  expect(view.coloring.elementColors).toBeUndefined();

  const badPalette = {
    ...saved,
    coloring: { ...saved.coloring, elementPalette: "jmol" },
  };
  expect(() => new ProjectView(badPalette)).toThrow(/element palette/);
  const badColor = {
    ...saved,
    coloring: { ...saved.coloring, elementColors: { Zr: "blue" } },
  };
  expect(() => new ProjectView(badColor)).toThrow(/element colors.*#rrggbb/);
});
