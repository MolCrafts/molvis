type MolvisSetting = import("@molcrafts/molvis-stage/settings", { with: {
  "resolution-mode": "import",
}}).MolvisSetting;
type Settings = import("@molcrafts/molvis-stage/settings", { with: {
  "resolution-mode": "import",
}}).Settings;

/** Subset of Stage used by the webview settings bridge. */
interface ConfigSettingsTarget {
  setConfig(config: Record<string, unknown>): void;
  settings: Pick<Settings, `set${Capitalize<keyof MolvisSetting>}`>;
}

type Group = "grid" | "graphics" | "lighting" | "effects";

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function matchesType(value: unknown, fallback: unknown): boolean {
  if (fallback === null) return value === null || Number.isFinite(value);
  if (typeof fallback === "number") return Number.isFinite(value);
  if (Array.isArray(fallback)) return Array.isArray(value);
  return typeof value === typeof fallback;
}

/** One host sends successive snapshots of overrides to one running Stage. */
export class WebviewSettings {
  private readonly owned = new Set<string>();

  constructor(
    private readonly app: ConfigSettingsTarget,
    private readonly defaults: MolvisSetting,
  ) {}

  applyConfigAndSettings(config: unknown, settings: unknown): string[] {
    const issues: string[] = [];
    if (isObject(config)) {
      try {
        this.app.setConfig(config);
      } catch (error) {
        issues.push(`molvis.config: ${String(error)}`);
      }
    }
    if (isObject(settings)) {
      issues.push(...this.applyMolvisSettings(settings));
    } else if (settings !== undefined) {
      issues.push("molvis.settings must be an object");
    }
    return issues;
  }

  applyMolvisSettings(settings: Record<string, unknown>): string[] {
    const issues: string[] = [];
    const target = this.app.settings;
    for (const key of Object.keys(settings)) {
      if (!Object.hasOwn(this.defaults, key))
        issues.push(`Unknown setting ${key}`);
    }

    const apply = (path: string, present: boolean, write: () => void) => {
      try {
        write();
        this.track(path, present);
      } catch (error) {
        issues.push(`${path}: ${String(error)}`);
      }
    };

    const scalar = <K extends Exclude<keyof MolvisSetting, Group>>(
      key: K,
      write: (value: MolvisSetting[K]) => void,
    ) => {
      const present = Object.hasOwn(settings, key);
      if (!present && !this.owned.has(key)) return;
      const fallback = this.defaults[key];
      const value = present ? settings[key] : fallback;
      if (!matchesType(value, fallback)) {
        issues.push(`Invalid value for ${key}`);
        return;
      }
      apply(key, present, () => write(value as MolvisSetting[K]));
    };
    scalar("showFps", (v) => target.setShowFps(v));
    scalar("cameraPanSpeed", (v) => target.setCameraPanSpeed(v));
    scalar("cameraRotateSpeed", (v) => target.setCameraRotateSpeed(v));
    scalar("cameraZoomSpeed", (v) => target.setCameraZoomSpeed(v));
    scalar("cameraInertia", (v) => target.setCameraInertia(v));
    scalar("cameraPanInertia", (v) => target.setCameraPanInertia(v));
    scalar("cameraMinRadius", (v) => target.setCameraMinRadius(v));
    scalar("cameraMaxRadius", (v) => target.setCameraMaxRadius(v));

    const group = (
      key: Group,
      write: (patch: Record<string, unknown>) => void,
    ) => {
      const input = Object.hasOwn(settings, key) ? settings[key] : {};
      if (!isObject(input)) {
        issues.push(`${key} must be an object`);
        return;
      }
      const defaults = this.defaults[key];
      const patch: Record<string, unknown> = {};
      for (const field of Object.keys(input)) {
        if (!Object.hasOwn(defaults, field))
          issues.push(`Unknown setting ${key}.${field}`);
      }
      for (const [field, fallback] of Object.entries(defaults)) {
        const path = `${key}.${field}`;
        if (!Object.hasOwn(input, field)) {
          if (this.owned.has(path)) patch[field] = fallback;
        } else if (matchesType(input[field], fallback)) {
          patch[field] = input[field];
        } else {
          issues.push(`Invalid value for ${path}`);
        }
      }
      const fields = Object.keys(patch);
      if (fields.length > 1) {
        try {
          write(patch);
          for (const field of fields)
            this.track(`${key}.${field}`, Object.hasOwn(input, field));
          return;
        } catch {
          // Retry individually after Stage rejects a group (e.g. an
          // unavailable effect) so valid siblings and resets still apply.
        }
      }
      for (const field of fields) {
        apply(`${key}.${field}`, Object.hasOwn(input, field), () =>
          write({ [field]: patch[field] }),
        );
      }
    };
    group("grid", (v) => target.setGrid(v));
    group("graphics", (v) => target.setGraphics(v));
    group("effects", (v) => target.setEffects(v));
    group("lighting", (v) => target.setLighting(v));
    return issues;
  }

  private track(path: string, present: boolean) {
    if (present) this.owned.add(path);
    else this.owned.delete(path);
  }
}
