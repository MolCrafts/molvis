import { NullEngine, Scene } from "@babylonjs/core";
import { describe, expect, it } from "@rstest/core";
import { OvitoStrategy } from "../../src/artist/categorical_theme";
import { getColorMap } from "../../src/artist/palette";
import { ModernTheme } from "../../src/artist/presets/modern";
import { StyleManager } from "../../src/artist/style_manager";
import type { Theme } from "../../src/artist/theme";

describe("TestStyleManager", () => {
  it("defaults to ModernTheme plus tab10", () => {
    const sm = new StyleManager(new Scene(new NullEngine()));
    expect(sm.getCategoricalTheme()).toBe("tab10");
    expect(sm.getTheme().name).toBe("Modern");
    expect(sm.getAtomStyle("C").color).toBe(
      new ModernTheme().getAtomStyle("C").color,
    );
  });

  it("keeps Modern element look when switching categorical theme", () => {
    const sm = new StyleManager(new Scene(new NullEngine()));
    sm.setCategoricalTheme("ovito");
    expect(sm.getCategoricalStrategy()).toBeInstanceOf(OvitoStrategy);
    expect(sm.getTheme().name).toBe("Modern");
    expect(sm.getTypeStyle("opls_1").color).toBe("#B6BDC7");
    sm.setTheme({ name: "Classic" } as Theme);
    expect(sm.getTheme().name).toBe("Modern");
  });

  it("switches the element palette without touching the categorical theme", () => {
    const sm = new StyleManager(new Scene(new NullEngine()));
    expect(sm.getElementPalette()).toBe("ovito");
    const ovitoOxygen = sm.getAtomStyle("O").color;

    sm.setElementPalette("vesta");
    expect(sm.getElementPalette()).toBe("vesta");
    expect(sm.getAtomStyle("O").color).toBe(
      new ModernTheme(getColorMap("vesta")).getAtomStyle("O").color,
    );
    expect(sm.getAtomStyle("O").color).not.toBe(ovitoOxygen);
    expect(sm.getCategoricalTheme()).toBe("tab10");

    sm.setElementPalette("ovito");
    expect(sm.getAtomStyle("O").color).toBe(ovitoOxygen);
  });

  it("layers per-element colour overrides on top of any palette", () => {
    const sm = new StyleManager(new Scene(new NullEngine()));
    sm.setElementPalette("vesta");
    const vestaLa = sm.getAtomStyle("La").color;
    sm.setElementColors({ zr: "#3B8FC4", Li: "#9b59b6" });
    expect(sm.getElementColors()).toEqual({ Zr: "#3b8fc4", Li: "#9b59b6" });
    expect(sm.getAtomStyle("Zr").color).toBe("#3b8fc4");
    expect(sm.getAtomStyle("zr").color).toBe("#3b8fc4");
    expect(sm.getAtomStyle("La").color).toBe(vestaLa);

    // Overrides outlive a palette switch.
    sm.setElementPalette("cpk");
    expect(sm.getAtomStyle("Zr").color).toBe("#3b8fc4");
    expect(sm.getAtomStyle("La").color).not.toBe(vestaLa);

    // Merge by default; null drops one; replace drops the rest.
    sm.setElementColors({ La: "#e0b04a", Li: null });
    expect(sm.getElementColors()).toEqual({ Zr: "#3b8fc4", La: "#e0b04a" });
    sm.setElementColors({ O: "#d03c3c" }, true);
    expect(sm.getElementColors()).toEqual({ O: "#d03c3c" });
    sm.setElementColors({}, true);
    expect(sm.getAtomStyle("Zr").color).toBe(
      new ModernTheme(getColorMap("cpk")).getAtomStyle("Zr").color,
    );
  });

  it("refuses an invalid override patch without changing anything", () => {
    const sm = new StyleManager(new Scene(new NullEngine()));
    sm.setElementColors({ Zr: "#3b8fc4" });
    expect(() => sm.setElementColors({ La: "#e0b04a", Zr: "blue" })).toThrow(
      /Zr.*#rrggbb/,
    );
    expect(() => sm.setElementColors({ Xx: "#e0b04a" })).toThrow(
      /unknown element/,
    );
    expect(() => sm.setElementColors(["Zr"])).toThrow(/object/);
    expect(sm.getElementColors()).toEqual({ Zr: "#3b8fc4" });
  });

  it("rejects unknown element palettes", () => {
    const sm = new StyleManager(new Scene(new NullEngine()));
    expect(() => sm.setElementPalette("jmol" as "vesta")).toThrow(/vesta/);
    expect(sm.getElementPalette()).toBe("ovito");
  });

  it("rejects unknown theme ids", () => {
    const sm = new StyleManager(new Scene(new NullEngine()));
    expect(() => sm.setCategoricalTheme("classic" as "tab10")).toThrow(/tab10/);
  });
});
