import { NullEngine, Scene } from "@babylonjs/core";
import { Frame } from "@molcrafts/molvis-core/molrs";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { SurfaceMesh } from "../../src/algo/surface_mesh";
import { hexToLinearRgb } from "../../src/artist/palette";
import { StyleManager } from "../../src/artist/style_manager";
import { CoordinationPolyhedraModifier } from "../../src/modifiers/CoordinationPolyhedraModifier";
import {
  type CoordinationPolyhedron,
  createDefaultContext,
  type PipelineContext,
  SelectionMask,
} from "../../src/pipeline/types";
import type { MolecularObject } from "../../src/scene/molecular_object";

interface Painted {
  name: string;
  triangles: number;
  color: readonly number[];
  opacity: number;
  linearRgb: boolean | undefined;
}

/** The artist surface layer the step paints into, recording each mesh. */
function fakeApp(elementColors: Record<string, string>) {
  const painted: Painted[] = [];
  const app = {
    artist: {
      surfaceLayer: () => ({
        dispose: () => {
          painted.length = 0;
        },
        add: (
          name: string,
          mesh: SurfaceMesh,
          color: readonly number[],
          style: { opacity: number; linearRgb?: boolean },
        ) => {
          painted.push({
            name,
            triangles: mesh.indices.length / 3,
            color,
            opacity: style.opacity,
            linearRgb: style.linearRgb,
          });
        },
        setVisible: () => {},
      }),
    },
    services: {
      styleManager: {
        getAtomStyle: (element: string) => ({ color: elementColors[element] }),
      },
    },
  } as unknown as MolecularObject;
  return { app, painted };
}

/** Vertices ±x (0, 1), ±y (2, 3), ±z (4, 5): 8 faces, 12 edges. */
function octahedron(center: number, element: string): CoordinationPolyhedron {
  return {
    center,
    element,
    vertices: Float64Array.from([
      2, 0, 0, -2, 0, 0, 0, 2, 0, 0, -2, 0, 0, 0, 2, 0, 0, -2,
    ]),
    triangles: Uint32Array.from([
      0, 2, 4, 2, 1, 4, 1, 3, 4, 3, 0, 4, 2, 0, 5, 1, 2, 5, 3, 1, 5, 0, 3, 5,
    ]),
    edges: Uint32Array.from([
      0, 2, 2, 1, 1, 3, 3, 0, 0, 4, 1, 4, 2, 4, 3, 4, 0, 5, 1, 5, 2, 5, 3, 5,
    ]),
  };
}

function contextWith(
  app: MolecularObject,
  producerId: string,
  polyhedra: CoordinationPolyhedron[],
): PipelineContext {
  const context = createDefaultContext(new Frame(), app);
  context.outputs.polyhedra.set(producerId, polyhedra);
  return context;
}

function companionOf(producerId: string): CoordinationPolyhedraModifier {
  const draw = new CoordinationPolyhedraModifier();
  draw.sourceOwnerId = producerId;
  return draw;
}

describe("CoordinationPolyhedraModifier", () => {
  it("paints faces in the overridden element colour over the palette", () => {
    const styleManager = new StyleManager(new Scene(new NullEngine()));
    styleManager.setElementPalette("vesta");
    const vestaLa = styleManager.getAtomStyle("La").color;
    styleManager.setElementColors({ Zr: "#3B8FC4" });
    const { app, painted } = fakeApp({});
    (
      app as unknown as { services: { styleManager: StyleManager } }
    ).services.styleManager = styleManager;
    companionOf("bonds").apply(
      new Frame(),
      contextWith(app, "bonds", [octahedron(0, "Zr"), octahedron(1, "La")]),
    );

    const zr = painted.find((p) => p.name.startsWith("polyhedra_Zr"));
    const la = painted.find((p) => p.name.startsWith("polyhedra_La"));
    expect(zr?.color).toEqual(hexToLinearRgb("#3b8fc4"));
    expect(la?.color).toEqual(hexToLinearRgb(vestaLa));
  });

  it("paints faces in the central atom's colour, one mesh per element, plus edges", () => {
    const { app, painted } = fakeApp({ Zr: "#00FF00", La: "#5AC449" });
    const draw = companionOf("bonds");
    draw.apply(
      new Frame(),
      contextWith(app, "bonds", [
        octahedron(0, "Zr"),
        octahedron(1, "Zr"),
        octahedron(2, "La"),
      ]),
    );

    const zr = painted.find((p) => p.name.startsWith("polyhedra_Zr"));
    const la = painted.find((p) => p.name.startsWith("polyhedra_La"));
    expect(zr?.triangles).toBe(16);
    expect(zr?.color).toEqual(hexToLinearRgb("#00FF00"));
    expect(zr?.opacity).toBe(0.6);
    expect(la?.color).toEqual(hexToLinearRgb("#5AC449"));
    const edges = painted.find((p) => p.name.startsWith("polyhedra_edges"));
    // 3 octahedra × 12 edges × 12 prism triangles.
    expect(edges?.triangles).toBe(3 * 12 * 12);
    expect(edges?.opacity).toBe(1);
  });

  it("paints faces and edges as linear RGB, encoded like the atom impostors", () => {
    // The surface shader writes other layers' (sRGB) colours as given; the
    // polyhedra are fed hexToLinearRgb and must ask for the sRGB encode, or
    // they come out darker and more saturated than their centre atom.
    const { app, painted } = fakeApp({ Zr: "#00FF00" });
    companionOf("bonds").apply(
      new Frame(),
      contextWith(app, "bonds", [octahedron(0, "Zr")]),
    );
    expect(painted.length).toBe(2);
    for (const layer of painted) expect(layer.linearRgb).toBe(true);
  });

  it("paints nothing for another producer's polyhedra", () => {
    const { app, painted } = fakeApp({ Zr: "#00FF00" });
    companionOf("other").apply(
      new Frame(),
      contextWith(app, "bonds", [octahedron(0, "Zr")]),
    );
    expect(painted).toEqual([]);
  });

  it("limits polyhedra to selected centres under a selection scope", () => {
    const { app } = fakeApp({ Zr: "#00FF00" });
    const draw = companionOf("bonds");
    const context = contextWith(app, "bonds", [
      octahedron(0, "Zr"),
      octahedron(5, "Zr"),
    ]);
    context.currentSelection = SelectionMask.fromIndices(6, [5]);
    expect(draw.shownPolyhedra(context).map((p) => p.center)).toEqual([5]);
  });

  it("hides edges on request", () => {
    const { app, painted } = fakeApp({ Zr: "#00FF00" });
    const draw = companionOf("bonds");
    draw.setStyle({ showEdges: false });
    draw.apply(new Frame(), contextWith(app, "bonds", [octahedron(0, "Zr")]));
    expect(painted.map((p) => p.name.split("#")[0])).toEqual(["polyhedra_Zr"]);
  });

  it("refuses a style it cannot draw", () => {
    const draw = new CoordinationPolyhedraModifier();
    expect(() => draw.setStyle({ opacity: 1.5 })).toThrow(/opacity/);
    expect(() => draw.setStyle({ edgeColor: "red" })).toThrow(/#RRGGBB/);
    expect(draw.style.opacity).toBe(0.6);
  });

  it("round-trips its style and ignores invalid saved values", () => {
    const draw = new CoordinationPolyhedraModifier();
    draw.setStyle({ opacity: 0.8, edgeWidth: 0.1, edgeColor: "#112233" });
    const restored = new CoordinationPolyhedraModifier();
    expect(
      restored.restoreParams(JSON.parse(JSON.stringify(draw.params()))),
    ).toEqual([]);
    expect(restored.style).toEqual(draw.style);

    expect(
      restored.restoreParams({ opacity: 7, edgeColor: "blue" }),
    ).toHaveLength(2);
    expect(restored.style).toEqual(draw.style);
  });
});
