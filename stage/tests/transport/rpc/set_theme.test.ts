import { describe, expect, it } from "@rstest/core";
import type { MolvisApp } from "../../../src/app";
import type { CategoricalThemeId } from "../../../src/artist/categorical_theme";
import { RPCRouter } from "../../../src/transport/rpc/router";

function request(method: string, params: Record<string, unknown>) {
  return { jsonrpc: "2.0" as const, id: 1, method, params };
}

function mockThemeApp() {
  const themes: CategoricalThemeId[] = [];
  let recolor = 0;
  let renders = 0;
  const themesPassedToSetTheme: unknown[] = [];

  const app = {
    frame: undefined,
    events: { emit() {} },
    styleManager: {
      setCategoricalTheme: (id: CategoricalThemeId) => {
        themes.push(id);
      },
      setTheme: (theme: unknown) => {
        themesPassedToSetTheme.push(theme);
      },
    },
    artist: {
      recolorFromTheme: () => {
        recolor += 1;
      },
    },
    applyPipeline: async () => null,
    world: {
      renderOnce: () => {
        renders += 1;
      },
    },
  } as unknown as MolvisApp;

  return {
    app,
    themes,
    get recolor() {
      return recolor;
    },
    get renders() {
      return renders;
    },
    themesPassedToSetTheme,
  };
}

describe("TestHandleSetTheme", () => {
  it("accepts tab10 and ovito", async () => {
    const mock = mockThemeApp();
    const router = new RPCRouter(mock.app);

    const tab10 = await router.execute(
      request("view.set_theme", { theme: "tab10" }),
    );
    expect(tab10.content.error).toBeUndefined();
    expect(tab10.content.result).toEqual({ success: true, theme: "tab10" });

    const ovito = await router.execute(
      request("view.set_theme", { theme: "ovito" }),
    );
    expect(ovito.content.error).toBeUndefined();
    expect(ovito.content.result).toEqual({ success: true, theme: "ovito" });

    expect(mock.themes).toEqual(["tab10", "ovito"]);
    expect(mock.recolor).toBe(2);
    expect(mock.renders).toBe(2);
    expect(mock.themesPassedToSetTheme).toEqual([]);
  });

  it("rejects retired and unknown ids", async () => {
    const mock = mockThemeApp();
    const router = new RPCRouter(mock.app);

    for (const theme of ["classic", "modern", "vivid", "neon", "OVITO"]) {
      const response = await router.execute(
        request("view.set_theme", { theme }),
      );
      expect(response.content.error?.message).toMatch(/tab10/);
    }
    expect(mock.themes).toEqual([]);
  });
});

describe("view.set_element_palette", () => {
  function paletteApp() {
    const palettes: string[] = [];
    const app = {
      setElementPalette: async (id: string) => {
        palettes.push(id);
      },
      world: { renderOnce() {} },
    } as unknown as MolvisApp;
    return { app, palettes };
  }

  it("switches to VESTA's element colours", async () => {
    const { app, palettes } = paletteApp();
    const response = await new RPCRouter(app).execute(
      request("view.set_element_palette", { palette: "vesta" }),
    );
    expect(response.content.error).toBeUndefined();
    expect(response.content.result).toEqual({
      success: true,
      palette: "vesta",
    });
    expect(palettes).toEqual(["vesta"]);
  });

  it("refuses a palette it does not have", async () => {
    const { app, palettes } = paletteApp();
    const response = await new RPCRouter(app).execute(
      request("view.set_element_palette", { palette: "jmol" }),
    );
    expect(response.content.error?.code).toBe(-32602);
    expect(response.content.error?.message).toMatch(/vesta/);
    expect(palettes).toEqual([]);
  });
});

describe("view.set_element_colors", () => {
  function colorsApp() {
    const calls: { patch: unknown; replace: boolean }[] = [];
    let current: Record<string, string> = {};
    const app = {
      setElementColors: async (
        patch: Record<string, string | null>,
        replace: boolean,
      ) => {
        calls.push({ patch, replace });
        const next: Record<string, string> = replace ? {} : { ...current };
        for (const [element, color] of Object.entries(patch)) {
          if (color === null) delete next[element];
          else next[element] = color;
        }
        current = next;
      },
      getElementColors: () => ({ ...current }),
      world: { renderOnce() {} },
    } as unknown as MolvisApp;
    return { app, calls };
  }

  it("normalises the patch and answers with every override in force", async () => {
    const { app, calls } = colorsApp();
    const router = new RPCRouter(app);
    await router.execute(
      request("view.set_element_colors", { colors: { Zr: "#3B8FC4" } }),
    );
    const response = await router.execute(
      request("view.set_element_colors", {
        colors: { la: "#e0b04a", Li: null },
      }),
    );
    expect(response.content.error).toBeUndefined();
    expect(response.content.result).toEqual({
      success: true,
      colors: { Zr: "#3b8fc4", La: "#e0b04a" },
    });
    expect(calls[1]).toEqual({
      patch: { La: "#e0b04a", Li: null },
      replace: false,
    });
  });

  it("replaces every override on request", async () => {
    const { app } = colorsApp();
    const router = new RPCRouter(app);
    await router.execute(
      request("view.set_element_colors", { colors: { Zr: "#3b8fc4" } }),
    );
    const response = await router.execute(
      request("view.set_element_colors", {
        colors: { O: "#d03c3c" },
        replace: true,
      }),
    );
    expect(response.content.result).toEqual({
      success: true,
      colors: { O: "#d03c3c" },
    });
  });

  it("refuses an invalid patch before changing anything", async () => {
    const { app, calls } = colorsApp();
    const router = new RPCRouter(app);
    for (const params of [
      { colors: { Zr: "blue" } },
      { colors: { Xx: "#3b8fc4" } },
      { colors: "Zr" },
      { colors: { Zr: "#3b8fc4" }, replace: "yes" },
    ]) {
      const response = await router.execute(
        request("view.set_element_colors", params),
      );
      expect(response.content.error?.code).toBe(-32602);
    }
    expect(calls).toEqual([]);
  });
});

describe("view.set_background", () => {
  it("sets the canvas colour and refuses what is not hex", async () => {
    let background = "#33334D";
    const app = {
      setBackgroundColor(color: string) {
        if (!/^#[0-9a-fA-F]{6}([0-9a-fA-F]{2})?$/.test(color))
          throw new Error("Background must be a six- or eight-digit hex color");
        background = color.toUpperCase();
      },
      getBackgroundColor: () => background,
    } as unknown as MolvisApp;
    const router = new RPCRouter(app);
    const ok = await router.execute(
      request("view.set_background", { color: "#ffffff" }),
    );
    expect(ok.content.result).toEqual({
      success: true,
      background: "#FFFFFF",
    });
    const bad = await router.execute(
      request("view.set_background", { color: "white" }),
    );
    expect(bad.content.error?.code).toBe(-32602);
    expect(bad.content.error?.message).toMatch(/hex color.*"white"/);
    expect(background).toBe("#FFFFFF");
  });
});
