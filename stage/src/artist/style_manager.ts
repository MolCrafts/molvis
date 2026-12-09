import { Color3, type Scene, StandardMaterial } from "@babylonjs/core";
import {
  getVanDerWaalsRadius,
  isMetalElement,
  normalizeElement,
} from "../system/elements";
import {
  type CategoricalColorStrategy,
  type CategoricalThemeId,
  findCategoricalTheme,
} from "./categorical_theme";
import {
  type ElementColors,
  type ElementPaletteId,
  findElementPalette,
  parseElementColorsPatch,
} from "./element_palette";
import {
  Material,
  type MaterialInput,
  type MaterialStyle,
  type MaterialTarget,
} from "./material";
import { ModernTheme } from "./presets/modern";
import type { BondColorMode } from "./representation";
import {
  type AtomVisibility,
  BALL_AND_STICK,
  Representation,
  type RepresentationStyle,
} from "./representation";
import type { AtomStyle, BondStyle, Theme } from "./theme";

export class StyleManager {
  private currentTheme: Theme;
  private categoricalId: CategoricalThemeId = "tab10";
  private elementPaletteId: ElementPaletteId = "ovito";
  private elementColors: ElementColors = {};
  private categoricalStrategy: CategoricalColorStrategy =
    findCategoricalTheme("tab10").strategy;
  private scene: Scene;
  private materialCache: Map<string, StandardMaterial> = new Map();

  private _representation: RepresentationStyle = BALL_AND_STICK;
  private materials: Record<MaterialTarget, MaterialStyle> = {
    atom: new Material({ preset: "matte" }),
    bond: new Material({ preset: "matte" }),
  };
  private bondColorMode: BondColorMode = "split";

  public getMaterial(target: MaterialTarget): MaterialStyle {
    return this.materials[Material.target(target)];
  }

  public setMaterial(target: MaterialTarget, input: MaterialInput): void {
    const key = Material.target(target);
    const value = new Material(input);
    this.materials = { ...this.materials, [key]: value };
  }

  public getBondColorMode(): BondColorMode {
    return this.bondColorMode;
  }
  public setBondColorMode(mode: BondColorMode): void {
    if (mode !== "split" && mode !== "theme")
      throw new Error("Bond color mode must be split or theme");
    this.bondColorMode = mode;
  }

  // Simulation-box visibility. Persistent across redraws: the box mesh is
  // recreated on every full draw, so a transient mesh.setEnabled() would not
  // survive a re-render. DrawFrameCommand / app consult this before drawing.
  private _showBox = true;
  // Box edge thickness multiplier. Persisted here (not just on the mesh)
  // because DrawBoxCommand recreates the sim_box mesh on every full draw —
  // a value stored only on the mesh would reset to 1.0 on the next redraw.
  private _boxThicknessScale = 1.0;

  constructor(scene: Scene) {
    this.scene = scene;
    this.currentTheme = new ModernTheme();
  }

  /**
   * @description Select a registered categorical theme (`tab10`, `ovito`
   * or a plugin's). Element colours stay on {@link ModernTheme}.
   * @param id - Registered theme id. Other strings throw.
   */
  public setCategoricalTheme(id: CategoricalThemeId): void {
    this.categoricalStrategy = findCategoricalTheme(id).strategy;
    this.categoricalId = id;
    this.materialCache.clear();
  }

  /**
   * @description Select the registered element palette atoms (and the
   * polyhedra around them) are drawn in. Callers re-run the pipeline to
   * repaint.
   * @param id - Registered palette id. Other strings throw.
   */
  public setElementPalette(id: ElementPaletteId): void {
    this.currentTheme = new ModernTheme(findElementPalette(id).colorMap);
    this.elementPaletteId = id;
    this.materialCache.clear();
  }

  /** @returns Current element palette id. */
  public getElementPalette(): ElementPaletteId {
    return this.elementPaletteId;
  }

  /**
   * @description Override the colour of single elements on top of the
   * active palette (VESTA's per-element colour edit). The overrides outlive
   * palette switches; atoms and the polyhedra around them follow. Callers
   * re-run the pipeline to repaint.
   * @param patch - `{element: "#rrggbb" | null}`; `null` drops an override.
   *   Validated whole first ({@link parseElementColorsPatch}): an invalid
   *   entry throws and changes nothing.
   * @param replace - Drop every override not in `patch` first.
   */
  public setElementColors(patch: unknown, replace = false): void {
    const parsed = parseElementColorsPatch(patch);
    const next: Record<string, string> = replace
      ? {}
      : { ...this.elementColors };
    for (const [element, color] of Object.entries(parsed)) {
      if (color === null) delete next[element];
      else next[element] = color;
    }
    this.elementColors = next;
    this.materialCache.clear();
  }

  /** @returns Copy of the per-element colour overrides. */
  public getElementColors(): Record<string, string> {
    return { ...this.elementColors };
  }

  /** @returns Current product theme id. */
  public getCategoricalTheme(): CategoricalThemeId {
    return this.categoricalId;
  }

  /** @returns Strategy used for type / cluster / Color-by-property keys. */
  public getCategoricalStrategy(): CategoricalColorStrategy {
    return this.categoricalStrategy;
  }

  /**
   * Kept for hosts that still pass a {@link Theme}. Element look stays Modern;
   * use {@link setCategoricalTheme} to change type colours.
   */
  public setTheme(_theme: Theme) {
    this.materialCache.clear();
  }

  public setRepresentation(repr: RepresentationStyle) {
    this._representation = new Representation(repr);
  }

  public getRepresentation(): RepresentationStyle {
    return this._representation;
  }

  public setAtomRadiusScale(scale: number) {
    this._representation = {
      ...this._representation,
      atomRadiusScale: scale,
    };
  }

  public setBondRadiusScale(scale: number) {
    this._representation = {
      ...this._representation,
      bondRadiusScale: scale,
    };
  }

  public setAtomVisibility(visibility: AtomVisibility) {
    this._representation = {
      ...this._representation,
      atomVisibility: visibility,
    };
  }

  public setShowBonds(show: boolean) {
    this._representation = {
      ...this._representation,
      showBonds: show,
    };
  }

  public setShowBox(show: boolean) {
    this._showBox = show;
  }

  public getShowBox(): boolean {
    return this._showBox;
  }

  public setBoxThicknessScale(scale: number) {
    this._boxThicknessScale = scale;
  }

  public getBoxThicknessScale(): number {
    return this._boxThicknessScale;
  }

  public getAtomRadiusScale(): number {
    return this._representation.atomRadiusScale;
  }

  public getBondRadiusScale(): number {
    return this._representation.bondRadiusScale;
  }

  public getTheme(): Theme {
    return this.currentTheme;
  }

  /**
   * An element's colour and radius. The radius follows `representation`
   * — the global one unless a representation layer draws its own.
   */
  public getAtomStyle(
    element: string,
    representation: RepresentationStyle = this._representation,
  ): AtomStyle {
    const normalized = normalizeElement(element);
    const style = this.currentTheme.getAtomStyle(normalized);
    return {
      ...style,
      color: this.elementColors[normalized] ?? style.color,
      radius: this.resolveAtomRadius(style.radius, representation, normalized),
    };
  }

  public getTypeStyle(
    type: string,
    representation: RepresentationStyle = this._representation,
  ): AtomStyle {
    const style = this.currentTheme.getTypeStyle(type);
    return {
      ...style,
      radius: this.resolveAtomRadius(style.radius, representation),
    };
  }

  public getBondStyle(
    order: number,
    representation: RepresentationStyle = this._representation,
  ): BondStyle {
    const style = this.currentTheme.getBondStyle(order);
    return {
      ...style,
      radius: style.radius * representation.bondRadiusScale,
    };
  }

  /** @param color - `#RRGGBB` edge colour; the theme's when omitted. */
  public getBoxMaterial(color?: string): StandardMaterial {
    const hex = color ?? this.currentTheme.boxColor;
    const key = `box_${this.currentTheme.name}_${hex}`;
    const cached = this.materialCache.get(key);
    if (cached) return cached;

    const mat = new StandardMaterial(key, this.scene);
    mat.diffuseColor = Color3.FromHexString(hex);

    this.materialCache.set(key, mat);
    return mat;
  }

  private resolveAtomRadius(
    themeRadius: number,
    representation: RepresentationStyle,
    element?: string,
  ): number {
    const tubeJoint =
      representation.atomVisibility === "tube-joints" ||
      (representation.atomVisibility === "metal-tube-joints" &&
        (!element || !isMetalElement(element)));
    if (tubeJoint) {
      return (
        this.currentTheme.getBondStyle(1).radius *
        representation.bondRadiusScale
      );
    }
    let radius = themeRadius;
    if (representation.atomRadiusMode === "vdw") {
      radius = element ? getVanDerWaalsRadius(element) : 1.7;
    } else if (representation.atomRadiusMode === "uniform") {
      radius = representation.uniformAtomRadius;
    }
    return radius * representation.atomRadiusScale;
  }
}
