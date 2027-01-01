import {
  commands,
  type Modifier,
  ModifierRegistry,
  type Molvis,
  namespacePluginId,
  type Overlay,
  type PluginModeFactory,
  registerCategoricalTheme,
  registerElementPalette,
  registerOverlayType,
  registerProjectState,
  registerRepresentation,
} from "@molcrafts/molvis-stage";
import {
  extractMessage,
  registerFormatReader,
  registerFormatWriter,
} from "@molcrafts/molvis-stage/io";
import { openPluginDialog } from "../contributions/dialog_host";
import { registerModifierPanel } from "../contributions/modifier_panels";
import { tabPluginModes } from "../contributions/plugin_modes";
import {
  registerAnalysis,
  registerDialog,
  registerModePanel,
  registerModeTab,
  registerPanel,
  registerPluginCache,
  registerSettingsSection,
  registerToolbarAction,
} from "../contributions/ui";
import { pluginStorageNamespace } from "../storage";
import type {
  CommandToolbarOptions,
  Disposer,
  ModePanelSpec,
  PluginAnalysisSpec,
  PluginAPI,
  PluginCacheSpec,
  PluginCommandFn,
  PluginDialogSpec,
  PluginLogger,
  PluginPanelSpec,
  PluginRpcHandler,
  SettingsSectionSpec,
} from "../types";

export interface CreatedPluginAPI {
  api: PluginAPI;
  disposeAll: () => void;
}

function makeLogger(pluginId: string): PluginLogger {
  const tag = `[plugin:${pluginId}]`;
  return {
    info: (...args) => console.info(tag, ...args),
    warn: (...args) => console.warn(tag, ...args),
    error: (...args) => console.error(tag, ...args),
  };
}

function reportCommandError(
  app: Molvis,
  log: PluginLogger,
  label: string,
  error: unknown,
  errorMode?: "propagate",
): void {
  try {
    log.error(label, error);
  } catch {
    // Still report the failure if the console cannot inspect the thrown value.
  }
  if (errorMode === "propagate") throw error;

  let detail = "Unknown error";
  try {
    const message = extractMessage(error);
    if (message.trim()) detail = message;
  } catch {
    // A plugin can reject with an object whose message getter throws.
  }

  try {
    app.events.emit("status-message", {
      type: "error",
      text: `${label}: ${detail}`,
    });
  } catch {
    // A listener may have already received the status. Do not emit it twice.
  }
}

/** The plugin's modifier, reporting its namespaced kind as its type. */
function tagModifier(modifier: Modifier, kind: string): Modifier {
  Object.defineProperty(modifier, "typeId", {
    value: kind,
    enumerable: false,
    configurable: true,
  });
  return modifier;
}

/**
 * Namespace every contribution id under `plugin.<pluginId>.`.
 *
 * Delegates to the engine's single implementation so the host and the stage
 * mode panel cannot disagree about the scheme. Do not reintroduce a local
 * "already namespaced?" heuristic: the previous one treated any dotted id as
 * pre-namespaced, so two plugins both registering, say, `settings.about`
 * silently shared one id.
 */
function ns(pluginId: string, id: string): string {
  return namespacePluginId(pluginId, id);
}

export function createPluginAPI(
  app: Molvis,
  pluginId: string,
): CreatedPluginAPI {
  const disposers: Disposer[] = [];
  // An async activate() can resume after disable or reload. Never let its
  // registrations replace a newer activation with the same namespaced ids.
  let disposed = false;
  const track = (d: Disposer): void => {
    if (disposed) d();
    else disposers.push(d);
  };

  const api: PluginAPI = {
    app,
    pluginId,
    log: makeLogger(pluginId),
    storage: pluginStorageNamespace(pluginId),

    modifiers: {
      register(kind, category, factory, options) {
        if (disposed) return;
        // ModifierRegistry.register silently replaces a same-named entry, so
        // an un-namespaced `kind` let one plugin clobber another's modifier
        // and property panel with no warning.
        const namespaced = ns(pluginId, kind);
        ModifierRegistry.register({
          type: namespaced,
          name: namespaced,
          category,
          factory: () => tagModifier(factory(), namespaced),
        });
        track(() => {
          ModifierRegistry.unregister(namespaced);
        });
        if (options?.panel) {
          track(registerModifierPanel(namespaced, options.panel));
        }
      },
    },

    modes: {
      register(id: string, factory: PluginModeFactory, options) {
        if (disposed) return;
        const mm = app.modeManager;
        if (!mm) {
          throw new Error("Cannot register mode on a headless app");
        }
        const namespaced = ns(pluginId, id);
        track(mm.registerPluginMode(namespaced, factory));
        track(tabPluginModes.register(namespaced, factory));
        if (options?.panel) {
          const panelId = ns(pluginId, options.panel.id);
          track(
            registerModePanel(namespaced, { ...options.panel, id: panelId }),
          );
        }
        if (options?.tab) {
          track(
            registerModeTab({
              mode: namespaced,
              label: options.tab.label,
              icon: options.tab.icon,
              order: options.tab.order,
            }),
          );
        }
      },
      registerToolsPanel(mode: string, spec: ModePanelSpec) {
        if (disposed) return;
        track(registerModePanel(mode, { ...spec, id: ns(pluginId, spec.id) }));
      },
    },

    analysis: {
      register(spec: PluginAnalysisSpec) {
        if (disposed) return;
        const id = ns(pluginId, spec.id);
        track(registerAnalysis({ ...spec, id }));
      },
    },

    commands: {
      register<A, R>(
        name: string,
        fn: PluginCommandFn<A, R>,
        options?: { toolbar?: CommandToolbarOptions },
      ) {
        if (disposed) return;
        const fullName = ns(pluginId, name);
        track(
          commands.register({
            name: fullName,
            title: options?.toolbar?.label ?? name,
            description: `Plugin ${pluginId} command ${name}`,
            params: {},
            // The plugin checks its own args; the host has no schema.
            unchecked: true,
            run: (app, params) => (fn as PluginCommandFn)(app, params),
          }),
        );
        if (options?.toolbar) {
          const tb = options.toolbar;
          const toolbarId = tb.id ? ns(pluginId, tb.id) : `${fullName}.toolbar`;
          const { args, label } = tb;
          const opensDialog = tb.opensDialog
            ? ns(pluginId, tb.opensDialog)
            : undefined;
          track(
            registerToolbarAction({
              id: toolbarId,
              label,
              icon: tb.icon,
              order: tb.order,
              isVisible: tb.isVisible,
              opensDialog,
              onClick: async (a, errorMode) => {
                let result: unknown;
                try {
                  result = await fn(a, args as A);
                } catch (error) {
                  reportCommandError(a, api.log, label, error, errorMode);
                  return;
                }
                if (opensDialog) {
                  openPluginDialog(opensDialog);
                }
                return result;
              },
            }),
          );
        }
      },
    },

    dialogs: {
      register(spec: PluginDialogSpec) {
        if (disposed) return;
        const id = ns(pluginId, spec.id);
        track(registerDialog({ ...spec, id }));
      },
    },

    panels: {
      register(spec: PluginPanelSpec) {
        if (disposed) return;
        if (spec.position !== "bottom") {
          throw new Error(
            `Plugin panel position '${String(spec.position)}' is not supported (v1: bottom only)`,
          );
        }
        const id = ns(pluginId, spec.id);
        track(registerPanel({ ...spec, id }));
      },
    },

    overlays: {
      add(overlay: Overlay) {
        if (disposed) return;
        app.overlayManager.add(overlay);
        track(() => {
          try {
            app.overlayManager.remove(overlay.id);
          } catch {
            /* already gone */
          }
        });
      },
      registerType(descriptor) {
        const type = ns(pluginId, descriptor.type);
        track(registerOverlayType({ ...descriptor, type }));
      },
    },

    formats: {
      registerReader(descriptor, reader) {
        const format = ns(pluginId, descriptor.format);
        track(registerFormatReader({ ...descriptor, format }, reader));
      },
      registerWriter(format, writer) {
        track(registerFormatWriter(ns(pluginId, format), writer));
      },
    },

    representations: {
      register(style) {
        track(registerRepresentation({ ...style, id: ns(pluginId, style.id) }));
      },
    },

    palettes: {
      registerElementPalette(palette) {
        track(
          registerElementPalette({ ...palette, id: ns(pluginId, palette.id) }),
        );
      },
      registerCategoricalTheme(theme) {
        track(
          registerCategoricalTheme({ ...theme, id: ns(pluginId, theme.id) }),
        );
      },
    },

    settings: {
      registerSection(spec: SettingsSectionSpec) {
        if (disposed) return;
        const id = ns(pluginId, spec.id);
        track(registerSettingsSection({ ...spec, id }));
      },
    },

    project: {
      register(spec) {
        // Calls through `spec`: a class instance keeps its methods.
        track(
          registerProjectState({
            id: ns(pluginId, spec.id),
            save: () => spec.save(),
            restore: (state) => spec.restore(state),
          }),
        );
      },
    },

    caches: {
      register(spec: PluginCacheSpec) {
        if (disposed) return;
        const id = ns(pluginId, spec.id);
        track(registerPluginCache({ ...spec, id }));
      },
    },

    rpc: {
      registerMethod(name: string, handler: PluginRpcHandler) {
        if (disposed) return;
        const fullName = ns(pluginId, name);
        track(
          commands.register({
            name: fullName,
            title: name,
            description: `Plugin ${pluginId} method ${name}`,
            params: {},
            // The plugin checks its own params; the host has no schema.
            unchecked: true,
            // The registry is shared, so the call may come from another viewer
            // than the one the plugin was activated on.
            run: (app, params, buffers) =>
              handler(params, { app, buffers: [...buffers] }),
          }),
        );
      },
    },
  };

  return {
    api,
    disposeAll: () => {
      if (disposed) return;
      disposed = true;
      for (let i = disposers.length - 1; i >= 0; i--) {
        try {
          disposers[i]();
        } catch (err) {
          console.error(`[plugin:${pluginId}] dispose failed`, err);
        }
      }
      disposers.length = 0;
    },
  };
}
