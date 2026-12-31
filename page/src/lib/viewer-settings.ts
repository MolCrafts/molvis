import {
  DEFAULT_SETTING,
  type MolvisSetting,
  Settings,
} from "@molcrafts/molvis-stage";

export const VIEWER_SETTINGS_KEY = "molvis.viewer-settings.v1";
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

// Keep the dialog and stored preferences on the same numeric bounds.
export const cameraLimits = {
  cameraRotateSpeed: { min: 50, max: 2000 },
  cameraPanSpeed: { min: 50, max: 2000 },
  cameraZoomSpeed: { min: 1, max: 50 },
  cameraInertia: { min: 0, max: 1 },
  cameraPanInertia: { min: 0, max: 1 },
};
export const gridLimits = {
  opacity: { min: 0, max: 1 },
  size: { min: 10, max: 500 },
};
export const renderScaleLimits = { min: 0.5, max: 2 };

// The page starts with a smaller grid than a standalone Stage.
export const pageGrid = {
  enabled: DEFAULT_SETTING.grid.enabled,
  opacity: DEFAULT_SETTING.grid.opacity,
  size: 100,
};

export type ViewerPatch = Partial<
  Pick<MolvisSetting, keyof typeof cameraLimits | "showFps">
> & {
  grid?: Partial<typeof pageGrid>;
  graphics?: MolvisSetting["graphics"];
  lighting?: Partial<MolvisSetting["lighting"]>;
  effects?: Partial<MolvisSetting["effects"]>;
};

type Target = Pick<
  Settings,
  | "setShowFps"
  | "setCameraRotateSpeed"
  | "setCameraPanSpeed"
  | "setCameraZoomSpeed"
  | "setCameraInertia"
  | "setCameraPanInertia"
  | "setGrid"
  | "setGraphics"
  | "setLighting"
  | "setEffects"
>;

function apply(settings: Target, patch: ViewerPatch) {
  if (patch.showFps !== undefined) settings.setShowFps(patch.showFps);
  if (patch.cameraRotateSpeed !== undefined)
    settings.setCameraRotateSpeed(patch.cameraRotateSpeed);
  if (patch.cameraPanSpeed !== undefined)
    settings.setCameraPanSpeed(patch.cameraPanSpeed);
  if (patch.cameraZoomSpeed !== undefined)
    settings.setCameraZoomSpeed(patch.cameraZoomSpeed);
  if (patch.cameraInertia !== undefined)
    settings.setCameraInertia(patch.cameraInertia);
  if (patch.cameraPanInertia !== undefined)
    settings.setCameraPanInertia(patch.cameraPanInertia);
  if (patch.grid) settings.setGrid(patch.grid);
  if (patch.graphics) settings.setGraphics(patch.graphics);
  if (patch.lighting) settings.setLighting(patch.lighting);
  if (patch.effects) settings.setEffects(patch.effects);
}

function inRange(value: unknown, { min, max }: { min: number; max: number }) {
  return typeof value === "number" && value >= min && value <= max;
}

const defaults = { ...DEFAULT_SETTING, grid: pageGrid };
const groups = ["grid", "graphics", "lighting", "effects"] as const;

function isOverride(
  group: (typeof groups)[number],
  key: string,
  value: unknown,
) {
  const baseline = defaults[group];
  if (!Object.hasOwn(baseline, key)) return false;
  const initial: unknown = Reflect.get(baseline, key);
  if (value === initial || typeof value !== typeof initial) return false;
  if (group === "grid")
    return (
      key === "enabled" ||
      ((key === "size" || key === "opacity") && inRange(value, gridLimits[key]))
    );
  if (group === "graphics")
    return key === "fxaa" || inRange(value, renderScaleLimits);
  try {
    if (group === "effects") Settings.resolveEffects({ [key]: value });
    else {
      const lighting = Settings.resolveLighting({ [key]: value });
      if (key === "lightDir")
        return lighting.lightDir.some(
          (v, i) => v !== defaults.lighting.lightDir[i],
        );
    }
    return true;
  } catch {
    return false;
  }
}

// Check one leaf at a time so a bad field can't discard its siblings.
function overrides(input: ViewerPatch, host: ViewerPatch = {}): ViewerPatch {
  const result: ViewerPatch = {};
  if (
    typeof input.showFps === "boolean" &&
    input.showFps !== DEFAULT_SETTING.showFps &&
    host.showFps === undefined
  )
    result.showFps = input.showFps;
  for (const key of Object.keys(
    cameraLimits,
  ) as (keyof typeof cameraLimits)[]) {
    const value = input[key];
    if (
      host[key] === undefined &&
      value !== DEFAULT_SETTING[key] &&
      inRange(value, cameraLimits[key])
    )
      result[key] = value;
  }

  for (const group of groups) {
    const fields = input[group];
    if (!fields || typeof fields !== "object" || Array.isArray(fields))
      continue;
    const kept = Object.entries(fields).filter(([key, value]) => {
      if (Object.hasOwn(host[group] ?? {}, key)) return false;
      // Older hosts put SSAO and depth of field under graphics.
      if (
        group === "effects" &&
        (key === "ssao" || key === "dof") &&
        Object.hasOwn(host.graphics ?? {}, key)
      )
        return false;
      return isOverride(group, key, value);
    });
    if (kept.length) result[group] = Object.fromEntries(kept);
  }
  return result;
}

function read(store: Store): ViewerPatch {
  const raw = store.getItem(VIEWER_SETTINGS_KEY);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
        return parsed;
    } catch {
      // A subsequent edit can replace a damaged entry.
    }
  }
  return {};
}

export function restoreViewerSettings(
  settings: Target,
  host: ViewerPatch = {},
  store?: Store,
) {
  let saved: ViewerPatch;
  try {
    saved = read(store ?? localStorage);
  } catch {
    return;
  }
  apply(settings, overrides(saved, host));
}

/** Persist only successful dialog edits, never host or scene state. */
export function changeViewerSettings(
  settings: Target,
  patch: ViewerPatch,
  store?: Store,
) {
  apply(settings, patch);
  try {
    const storage = store ?? localStorage;
    const previous = read(storage);
    const saved = overrides({
      ...previous,
      ...patch,
      grid: { ...previous.grid, ...patch.grid },
      graphics: { ...previous.graphics, ...patch.graphics },
      lighting: { ...previous.lighting, ...patch.lighting },
      effects: { ...previous.effects, ...patch.effects },
    });
    if (Object.keys(saved).length)
      storage.setItem(VIEWER_SETTINGS_KEY, JSON.stringify(saved));
    else storage.removeItem(VIEWER_SETTINGS_KEY);
  } catch {
    // Storage may be blocked or full. The live edit still applies.
  }
}

export function resetViewerSettings(settings: Target, store?: Store) {
  apply(settings, defaults);
  try {
    (store ?? localStorage).removeItem(VIEWER_SETTINGS_KEY);
  } catch {
    // Reset the live viewer even when storage is unavailable.
  }
}
