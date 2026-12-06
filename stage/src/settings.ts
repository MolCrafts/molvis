import type { ArcRotateCamera, Observer, Scene } from "@babylonjs/core";
import type { MolvisApp } from "./app";
import { Material } from "./artist/material";

/**
 * User settings that can be adjusted at runtime
 */
// Grid configuration
export interface GridConfig {
  enabled?: boolean;
  mainColor?: string;
  lineColor?: string;
  opacity?: number;
  majorUnitFrequency?: number;
  minorUnitVisibility?: number;
  size?: number;
}

// Graphics configuration
export interface GraphicsConfig {
  fxaa?: boolean;
  hardwareScaling?: number;
}

export interface EffectsSettings {
  readonly outlineEnabled: boolean;
  readonly atomOutline: number;
  readonly bondOutline: number;
  /** Ambient occlusion of atoms and bonds. */
  readonly ssao: boolean;
  /** Soft shadows of atoms and bonds from the key light. */
  readonly shadows: boolean;
  readonly dof: boolean;
}

/**
 * User settings that can be adjusted at runtime
 */
export interface MolvisSetting {
  // Viewport information
  showFps: boolean;

  // Camera Controls
  cameraPanSpeed: number;
  cameraRotateSpeed: number;
  cameraZoomSpeed: number;
  cameraInertia: number;
  cameraPanInertia: number;

  // Camera Limits
  cameraMinRadius: number;
  cameraMaxRadius: number | null;

  // Lighting
  lighting: LightingSettings;

  // Rendering
  grid: GridConfig; // Settings usually hold concrete values
  graphics: GraphicsConfig;
  effects: EffectsSettings;
}

export interface LightingSettings {
  readonly lightDir: readonly [number, number, number];
  readonly ambient: number;
  readonly diffuse: number;
}

/**
 * Default user settings
 */
export const DEFAULT_SETTING: MolvisSetting = {
  showFps: false,
  cameraPanSpeed: 500,
  cameraRotateSpeed: 500,
  cameraZoomSpeed: 10,
  cameraInertia: 0.0,
  cameraPanInertia: 0.0,
  cameraMinRadius: 1,
  cameraMaxRadius: null,
  lighting: {
    lightDir: [0.5, 0.5, -1.0],
    ambient: 0.4,
    diffuse: 0.4,
  },
  grid: {
    enabled: false,
    mainColor: "#888888",
    lineColor: "#444444",
    opacity: 0.5,
    majorUnitFrequency: 10,
    minorUnitVisibility: 0.5,
    size: 1000,
  },
  effects: {
    outlineEnabled: false,
    atomOutline: 0,
    bondOutline: 0,
    ssao: false,
    shadows: false,
    dof: false,
  },
  graphics: {
    fxaa: true, // Low-cost AA
    hardwareScaling: 1.0, // 1.0 = native DPR, <1 faster/blurrier, >1 sharper/slower
  },
};

/**
 * Settings manager for runtime user preferences
 */
export class Settings {
  private values: MolvisSetting;
  private defaults: MolvisSetting;
  private app: MolvisApp;
  private adaptiveCameraObserver: Observer<Scene> | null = null;
  private readonly adaptivePanDistanceRef = 100;
  private readonly adaptivePanMaxFactor = 200;
  private readonly panBoostMultiplier = 5;
  private readonly minPanSensibility = 0.5;
  // Zoom is radius-proportional (BabylonJS wheelDeltaPercentage): one wheel
  // notch changes the radius by a constant fraction at every scale, so the
  // feel is identical for tiny and huge systems and independent of how far the
  // camera is from its anchor. cameraZoomSpeed is the user-facing knob.
  private readonly zoomPercentPerSpeed = 0.003;
  private readonly minWheelDeltaPercentage = 0.005;
  private readonly maxWheelDeltaPercentage = 0.3;

  constructor(app: MolvisApp, initialSetting?: Partial<MolvisSetting>) {
    this.app = app;
    this.defaults = defaultMolvisSettings();
    // Use helper to ensure deep merge of nested properties
    this.values = defaultMolvisSettings(initialSetting);
    const legacy = initialSetting?.lighting as
      | (LightingSettings & { specular?: number; specularPower?: number })
      | undefined;
    if (
      legacy &&
      (legacy.specular !== undefined || legacy.specularPower !== undefined)
    ) {
      const value = new Material({
        preset: "matte",
        specular: legacy.specular ?? 0,
        specularPower: legacy.specularPower ?? 4,
      });
      app.styleManager.setMaterial("atom", value);
      app.styleManager.setMaterial("bond", value);
    }
    this.applyAll();
    this.attachAdaptiveCameraControl();
  }

  /**
   * Set camera pan speed (maps to panningSensibility)
   */
  setCameraPanSpeed(speed: number): void {
    const next = this.sanitizePositive(speed, this.defaults.cameraPanSpeed);
    this.values.cameraPanSpeed = next;
    this.applyAdaptivePan();
  }

  /**
   * Set camera rotate speed (maps to angularSensibilityX/Y)
   */
  setCameraRotateSpeed(speed: number): void {
    const next = this.sanitizePositive(speed, this.defaults.cameraRotateSpeed);
    this.values.cameraRotateSpeed = next;
    this.camera.angularSensibilityX = next;
    this.camera.angularSensibilityY = next;
  }

  /**
   * Set camera zoom speed (maps to wheelDeltaPercentage — radius-proportional)
   */
  setCameraZoomSpeed(speed: number): void {
    const next = this.sanitizePositive(speed, this.defaults.cameraZoomSpeed);
    this.values.cameraZoomSpeed = next;
    this.applyZoomSpeed();
  }

  /**
   * Set camera inertia
   */
  setCameraInertia(inertia: number): void {
    const next = this.sanitizeInertia(inertia, this.defaults.cameraInertia);
    this.values.cameraInertia = next;
    this.camera.inertia = next;
  }

  setCameraPanInertia(inertia: number): void {
    const next = this.sanitizeInertia(inertia, this.defaults.cameraPanInertia);
    this.values.cameraPanInertia = next;
    this.camera.panningInertia = next;
  }

  /**
   * Set camera minimum radius
   */
  setCameraMinRadius(radius: number): void {
    this.values.cameraMinRadius = radius;
    this.camera.lowerRadiusLimit = radius;
  }

  /**
   * Set camera maximum radius
   */
  setCameraMaxRadius(radius: number | null): void {
    this.values.cameraMaxRadius = radius;
    this.camera.upperRadiusLimit = radius;
  }

  /**
   * Get camera pan speed (panningSensibility)
   */
  getCameraPanSpeed(): number {
    return this.values.cameraPanSpeed;
  }

  /**
   * Get camera rotate speed (angularSensibilityX/Y)
   */
  getCameraRotateSpeed(): number {
    return this.values.cameraRotateSpeed;
  }

  /**
   * Get camera zoom speed (wheelDeltaPercentage)
   */
  getCameraZoomSpeed(): number {
    return this.values.cameraZoomSpeed;
  }

  /**
   * Get camera inertia
   */
  getCameraInertia(): number {
    return this.values.cameraInertia;
  }

  getCameraPanInertia(): number {
    return this.values.cameraPanInertia;
  }

  /**
   * Get camera minimum radius
   */
  getCameraMinRadius(): number {
    return this.values.cameraMinRadius;
  }

  /**
   * Get camera maximum radius
   */
  getCameraMaxRadius(): number | null {
    return this.values.cameraMaxRadius;
  }

  setShowFps(show: boolean): void {
    this.values.showFps = show;
    this.app.events.emit("show-fps-change", show);
  }

  getShowFps(): boolean {
    return this.values.showFps;
  }

  /** Validate before changing live state; material parameters are not lighting. */
  static resolveLighting(
    input: Partial<LightingSettings>,
    base: LightingSettings = DEFAULT_SETTING.lighting,
  ): LightingSettings {
    for (const key of Object.keys(input))
      if (!["lightDir", "ambient", "diffuse"].includes(key))
        throw new Error(`Unknown lighting parameter '${key}'`);
    const next = { ...base, ...input };
    if (
      !Array.isArray(next.lightDir) ||
      next.lightDir.length !== 3 ||
      !next.lightDir.every(Number.isFinite) ||
      next.lightDir.every((x) => x === 0)
    )
      throw new Error("lightDir must be a nonzero finite 3-vector");
    for (const key of ["ambient", "diffuse"] as const)
      if (!Number.isFinite(next[key]) || next[key] < 0)
        throw new Error(`${key} must be finite and non-negative`);
    return Object.freeze({
      ...next,
      lightDir: Object.freeze([...next.lightDir] as [number, number, number]),
    });
  }

  static resolveEffects(
    input: Partial<EffectsSettings>,
    base: EffectsSettings = DEFAULT_SETTING.effects,
  ): EffectsSettings {
    for (const key of Object.keys(input))
      if (!Object.hasOwn(DEFAULT_SETTING.effects, key))
        throw new Error(`Unknown effect '${key}'`);
    const next = { ...base, ...input };
    for (const key of ["outlineEnabled", "ssao", "shadows", "dof"] as const)
      if (typeof next[key] !== "boolean")
        throw new Error(`${key} must be boolean`);
    for (const key of ["atomOutline", "bondOutline"] as const)
      if (
        typeof next[key] !== "number" ||
        !Number.isFinite(next[key]) ||
        next[key] < 0
      )
        throw new Error(`${key} must be finite and non-negative`);
    return Object.freeze(next);
  }

  setLighting(config: Partial<LightingSettings>): void {
    this.values.lighting = Settings.resolveLighting(
      config,
      this.values.lighting,
    );
    this.app.events.emit("lighting-change", this.values.lighting);
    this.app.world.renderOnce();
  }

  getLighting(): LightingSettings {
    return this.values.lighting;
  }
  getEffects(): EffectsSettings {
    return this.values.effects;
  }

  setEffects(config: Partial<EffectsSettings>): void {
    const previous = this.values.effects;
    const next = Settings.resolveEffects(config, previous);
    try {
      this.app.world.applyEffectsSettings(next);
      this.values.effects = next;
      this.app.events.emit("effects-change", next);
      this.app.world.renderOnce();
    } catch (error) {
      this.values.effects = previous;
      try {
        this.app.world.applyEffectsSettings(previous);
        this.app.events.emit("effects-change", previous);
        this.app.world.renderOnce();
      } catch (recovery) {
        throw new AggregateError(
          [error, recovery],
          "Effects update and recovery failed",
        );
      }
      throw error;
    }
  }

  getGrid(): GridConfig {
    return this.values.grid;
  }

  /** `input` over `base`, checked whole: throws naming the first bad field. */
  static resolveGrid(
    input: Partial<GridConfig>,
    base: GridConfig = DEFAULT_SETTING.grid,
  ): GridConfig {
    for (const key of Object.keys(input))
      if (!Object.hasOwn(DEFAULT_SETTING.grid, key))
        throw new Error(`Unknown grid parameter '${key}'`);
    const next = { ...base, ...input };
    if (typeof next.enabled !== "boolean")
      throw new Error("grid enabled must be boolean");
    for (const key of ["mainColor", "lineColor"] as const)
      if (typeof next[key] !== "string" || !/^#[0-9a-fA-F]{6}$/.test(next[key]))
        throw new Error(`grid ${key} must be #rrggbb`);
    for (const key of ["opacity", "minorUnitVisibility"] as const) {
      const value = next[key];
      if (typeof value !== "number" || !(value >= 0 && value <= 1))
        throw new Error(`grid ${key} must be in [0, 1]`);
    }
    for (const key of ["majorUnitFrequency", "size"] as const) {
      const value = next[key];
      if (typeof value !== "number" || !Number.isFinite(value) || value <= 0)
        throw new Error(`grid ${key} must be finite and > 0`);
    }
    return Object.freeze(next);
  }

  getGraphics(): GraphicsConfig {
    return this.values.graphics;
  }

  /**
   * Update Grid Settings
   */
  setGrid(config: Partial<GridConfig>): void {
    this.values.grid = Settings.resolveGrid(config, this.values.grid);

    // Notify Grid
    if (this.app.world?.grid) {
      this.app.world.grid.update(this.values.grid);
    }
  }

  /**
   * Update Graphics Settings
   */
  static resolveGraphics(
    config: Partial<GraphicsConfig>,
    base: GraphicsConfig = DEFAULT_SETTING.graphics,
  ): GraphicsConfig {
    for (const key of Object.keys(config))
      if (!["fxaa", "hardwareScaling"].includes(key))
        throw new Error(`Unknown graphics parameter '${key}'`);
    const next = { ...base, ...config };
    if (
      typeof next.fxaa !== "boolean" ||
      typeof next.hardwareScaling !== "number" ||
      !Number.isFinite(next.hardwareScaling) ||
      next.hardwareScaling <= 0
    )
      throw new Error("Invalid graphics quality settings");
    return Object.freeze(next);
  }

  setGraphics(config: Partial<GraphicsConfig>): void {
    const next = Settings.resolveGraphics(config, this.values.graphics);
    this.app.world.applyGraphicsSettings(next);
    this.values.graphics = next;
    this.app.events.emit("graphics-change", next);
    this.app.world.renderOnce();
  }

  /**
   * Reset all settings to defaults
   */
  reset(): void {
    this.setShowFps(this.defaults.showFps);
    this.setCameraPanSpeed(this.defaults.cameraPanSpeed);
    this.setCameraRotateSpeed(this.defaults.cameraRotateSpeed);
    this.setCameraZoomSpeed(this.defaults.cameraZoomSpeed);
    this.setCameraInertia(this.defaults.cameraInertia);
    this.setCameraPanInertia(this.defaults.cameraPanInertia);
    this.setCameraMinRadius(this.defaults.cameraMinRadius);
    this.setCameraMaxRadius(this.defaults.cameraMaxRadius);
    this.setLighting(this.defaults.lighting);
    this.setEffects(this.defaults.effects);
    this.setGrid(this.defaults.grid);
    this.setGraphics(this.defaults.graphics);
  }

  private applyAll(): void {
    this.setShowFps(this.values.showFps);
    this.setCameraRotateSpeed(this.values.cameraRotateSpeed);
    this.setCameraPanSpeed(this.values.cameraPanSpeed);
    this.setCameraZoomSpeed(this.values.cameraZoomSpeed);
    this.setCameraInertia(this.values.cameraInertia);
    this.setCameraPanInertia(this.values.cameraPanInertia);
    this.setCameraMinRadius(this.values.cameraMinRadius);
    this.setCameraMaxRadius(this.values.cameraMaxRadius);
    this.setLighting(this.values.lighting);
    this.setEffects(this.values.effects);
    this.setGrid(this.values.grid);
    this.setGraphics(this.values.graphics);
  }

  private get camera(): ArcRotateCamera {
    return this.app.world.camera;
  }

  private attachAdaptiveCameraControl(): void {
    if (this.adaptiveCameraObserver) {
      return;
    }

    this.adaptiveCameraObserver =
      this.app.world.scene.onBeforeRenderObservable.add(() => {
        this.applyAdaptivePan();
      });
  }

  private applyAdaptivePan(): void {
    const panFactor = this.getAdaptivePanFactor();

    this.camera.panningSensibility = Math.max(
      this.minPanSensibility,
      this.values.cameraPanSpeed / (panFactor * this.panBoostMultiplier),
    );
  }

  /**
   * Map the cameraZoomSpeed knob onto BabylonJS's radius-proportional wheel
   * zoom. Because the step scales with the current radius, one notch changes
   * the view by the same fraction whether the system spans 10 Å or 10,000 Å
   * and whether the camera is near or far from its target — fixing the "slow
   * on large systems / speed depends on distance" feel of the old
   * constant-step wheelPrecision. Set once (radius-invariant), not per frame.
   */
  private applyZoomSpeed(): void {
    this.camera.wheelDeltaPercentage = Math.min(
      this.maxWheelDeltaPercentage,
      Math.max(
        this.minWheelDeltaPercentage,
        this.values.cameraZoomSpeed * this.zoomPercentPerSpeed,
      ),
    );
  }

  private getAdaptivePanFactor(): number {
    const worldDistance = Math.max(
      this.camera.target.length(),
      this.camera.radius,
      1,
    );
    const normalized = worldDistance / this.adaptivePanDistanceRef;
    if (normalized <= 1) {
      return 1;
    }
    return Math.min(normalized, this.adaptivePanMaxFactor);
  }

  private sanitizePositive(value: number, fallback: number): number {
    if (!Number.isFinite(value) || value <= 0) return fallback;
    return value;
  }

  private sanitizeInertia(value: number, fallback: number): number {
    if (!Number.isFinite(value)) return fallback;
    if (value < 0) return 0;
    if (value > 1) return 1;
    return value;
  }
}

/**
 * Configure default settings (merge partial with defaults)
 */
export function defaultMolvisSettings(
  settings: Partial<MolvisSetting> = {},
): MolvisSetting {
  // Deep merge not implemented here, shallow merge of top keys.
  // For nested objects like lighting, grid, graphics we need to be careful.
  // Ideally we would do a deeper merge.
  const base = {
    ...DEFAULT_SETTING,
    grid: { ...DEFAULT_SETTING.grid },
    graphics: { ...DEFAULT_SETTING.graphics },
  };
  const legacyLighting = settings.lighting as
    | (LightingSettings & { specular?: unknown; specularPower?: unknown })
    | undefined;
  const {
    specular: _specular,
    specularPower: _power,
    ...lighting
  } = legacyLighting ?? {};
  base.lighting = Settings.resolveLighting(lighting);
  const legacyGraphics = settings.graphics as
    | (GraphicsConfig & {
        ssao?: boolean;
        dof?: boolean;
        shadows?: boolean;
        bloom?: boolean;
        ssr?: boolean;
        postProcessing?: boolean;
      })
    | undefined;
  const { ssao, dof, shadows, bloom, ssr, postProcessing, ...graphics } =
    legacyGraphics ?? {};
  if (bloom || ssr || postProcessing)
    throw new Error("Bloom, SSR and postProcessing are not supported");
  base.effects = Settings.resolveEffects({
    ...(ssao === undefined ? {} : { ssao }),
    ...(shadows === undefined ? {} : { shadows }),
    ...(dof === undefined ? {} : { dof }),
    ...settings.effects,
  });
  if (settings.grid) base.grid = { ...base.grid, ...settings.grid };
  base.graphics = Settings.resolveGraphics(graphics);

  // Copy other scalar props
  if (settings.showFps !== undefined) base.showFps = settings.showFps;
  if (settings.cameraPanSpeed !== undefined)
    base.cameraPanSpeed = settings.cameraPanSpeed;
  if (settings.cameraRotateSpeed !== undefined)
    base.cameraRotateSpeed = settings.cameraRotateSpeed;
  if (settings.cameraZoomSpeed !== undefined)
    base.cameraZoomSpeed = settings.cameraZoomSpeed;
  if (settings.cameraInertia !== undefined)
    base.cameraInertia = settings.cameraInertia;
  if (settings.cameraPanInertia !== undefined)
    base.cameraPanInertia = settings.cameraPanInertia;
  if (settings.cameraMinRadius !== undefined)
    base.cameraMinRadius = settings.cameraMinRadius;
  if (settings.cameraMaxRadius !== undefined)
    base.cameraMaxRadius = settings.cameraMaxRadius;

  return base;
}
