import type { Molvis, PluginModeFactory } from "@molcrafts/molvis-stage";
import type { Disposer } from "../types";

/**
 * Plugin interaction modes on every structure the page has open. A plugin is
 * activated once, on the page's own viewer; the viewers of other tabs come
 * and go, and each offers the same modes while it lives.
 */
export class PluginModes {
  private readonly modes = new Map<string, PluginModeFactory>();
  private readonly apps = new Map<Molvis, Map<string, Disposer>>();

  register(id: string, factory: PluginModeFactory): Disposer {
    this.modes.set(id, factory);
    for (const app of this.apps.keys()) this.attach(app, id, factory);
    return () => {
      this.modes.delete(id);
      for (const attached of this.apps.values()) {
        attached.get(id)?.();
        attached.delete(id);
      }
    };
  }

  addApp(app: Molvis): Disposer {
    this.apps.set(app, new Map());
    for (const [id, factory] of this.modes) this.attach(app, id, factory);
    return () => {
      for (const detach of this.apps.get(app)?.values() ?? []) detach();
      this.apps.delete(app);
    };
  }

  private attach(app: Molvis, id: string, factory: PluginModeFactory): void {
    const detach = app.modeManager?.registerPluginMode(id, factory);
    if (detach) this.apps.get(app)?.set(id, detach);
  }
}

/** The modes offered by the viewers of tabs beyond the page's own. */
export const tabPluginModes = new PluginModes();
