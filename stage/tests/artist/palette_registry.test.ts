import { NullEngine, Scene } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import "../setup_wasm";
import type { MolvisApp } from "../../src/app";
import {
  findCategoricalTheme,
  listCategoricalThemes,
  registerCategoricalTheme,
} from "../../src/artist/categorical_theme";
import {
  findElementPalette,
  listElementPalettes,
  registerElementPalette,
} from "../../src/artist/element_palette";
import { StyleManager } from "../../src/artist/style_manager";
import { commands } from "../../src/commands/catalog";
import { ParamError } from "../../src/pipeline/param_schema";

const RED = {
  id: "toy-red",
  label: "Toy red",
  colors: { O: "#ff0000" },
  fallback: "#ff0000",
};
const MONO = { id: "toy-mono", label: "Toy mono", colors: ["#00ff00"] };

function ids(entries: readonly { id: string }[]): string[] {
  return entries.map((entry) => entry.id);
}

async function rejection(run: () => unknown): Promise<unknown> {
  return Promise.resolve()
    .then(run)
    .catch((caught: unknown) => caught);
}

describe("element palette registry", () => {
  it("lists the built-ins in order through the registry", () => {
    expect(ids(listElementPalettes())).toEqual([
      "ovito",
      "cpk",
      "vivid",
      "vesta",
    ]);
    expect(findElementPalette("vesta").label).toBe("VESTA");
  });

  it("colours atoms with a registered palette and forgets it on dispose", () => {
    const dispose = registerElementPalette(RED);
    try {
      expect(ids(listElementPalettes()).at(-1)).toBe("toy-red");
      const sm = new StyleManager(new Scene(new NullEngine()));
      sm.setElementPalette("toy-red");
      expect(sm.getElementPalette()).toBe("toy-red");
      expect(sm.getAtomStyle("O").color).toBe("#FF0000");
      expect(sm.getAtomStyle("C").color).toBe("#FF0000");
    } finally {
      dispose();
    }
    expect(() => findElementPalette("toy-red")).toThrow(
      /Unknown element palette 'toy-red'/,
    );
    expect(ids(listElementPalettes())).not.toContain("toy-red");
  });

  it("refuses a duplicate id and invalid colours", () => {
    expect(() => registerElementPalette({ ...RED, id: "cpk" })).toThrow(
      /already registered/,
    );
    expect(() =>
      registerElementPalette({ ...RED, colors: { O: "red" } }),
    ).toThrow(/#rrggbb/);
    expect(() => registerElementPalette({ ...RED, fallback: "red" })).toThrow(
      /fallback/,
    );
  });

  it("view.set_element_palette accepts it and refuses unknown ids", async () => {
    const palettes: string[] = [];
    const app = {
      setElementPalette: async (id: string) => {
        palettes.push(id);
      },
      world: { renderOnce() {} },
    } as unknown as MolvisApp;
    const dispose = registerElementPalette(RED);
    try {
      await commands.execute("view.set_element_palette", app, {
        palette: "toy-red",
      });
      expect(palettes).toEqual(["toy-red"]);
      const error = await rejection(() =>
        commands.execute("view.set_element_palette", app, { palette: "jmol" }),
      );
      expect(error).toBeInstanceOf(ParamError);
      expect((error as Error).message).toMatch(
        /palette: must be one of .*vesta.*toy-red/,
      );
      expect(palettes).toEqual(["toy-red"]);
    } finally {
      dispose();
    }
  });
});

describe("categorical theme registry", () => {
  it("lists the built-ins in order through the registry", () => {
    expect(ids(listCategoricalThemes())).toEqual(["tab10", "ovito"]);
    expect(findCategoricalTheme("ovito").label).toBe("OVITO");
  });

  it("colours types with a registered theme and forgets it on dispose", () => {
    const dispose = registerCategoricalTheme(MONO);
    try {
      expect(ids(listCategoricalThemes())).toEqual([
        "tab10",
        "ovito",
        "toy-mono",
      ]);
      const sm = new StyleManager(new Scene(new NullEngine()));
      sm.setCategoricalTheme("toy-mono");
      expect(sm.getCategoricalTheme()).toBe("toy-mono");
      const strategy = sm.getCategoricalStrategy();
      expect(strategy.colorAt("any", 3)).toBe("#00FF00");
      expect([...strategy.colorForKeys(["a", "b"]).values()]).toEqual([
        "#00FF00",
        "#00FF00",
      ]);
    } finally {
      dispose();
    }
    expect(() => findCategoricalTheme("toy-mono")).toThrow(
      /Unknown categorical theme 'toy-mono'/,
    );
  });

  it("refuses a duplicate id and an empty or invalid colour list", () => {
    expect(() => registerCategoricalTheme({ ...MONO, id: "tab10" })).toThrow(
      /already registered/,
    );
    expect(() => registerCategoricalTheme({ ...MONO, colors: [] })).toThrow(
      /colors/,
    );
    expect(() =>
      registerCategoricalTheme({ ...MONO, colors: ["green"] }),
    ).toThrow(/#rrggbb/);
  });

  it("view.set_theme accepts it and refuses unknown ids", async () => {
    const themes: string[] = [];
    const app = {
      frame: undefined,
      events: { emit() {} },
      styleManager: {
        setCategoricalTheme: (id: string) => {
          themes.push(id);
        },
      },
      artist: { recolorFromTheme() {} },
      applyPipeline: async () => null,
      world: { renderOnce() {} },
    } as unknown as MolvisApp;
    const dispose = registerCategoricalTheme(MONO);
    try {
      await commands.execute("view.set_theme", app, { theme: "toy-mono" });
      expect(themes).toEqual(["toy-mono"]);
      const error = await rejection(() =>
        commands.execute("view.set_theme", app, { theme: "neon" }),
      );
      expect(error).toBeInstanceOf(ParamError);
      expect((error as Error).message).toMatch(
        /theme: must be one of .*tab10.*toy-mono/,
      );
    } finally {
      dispose();
    }
  });
});
