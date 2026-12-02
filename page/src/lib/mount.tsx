import {
  createCSSRuleFromTheme,
  FluentProvider,
} from "@fluentui/react-components";
import type { Molvis } from "@molcrafts/molvis-stage";
import { FluentShadowRoot } from "@molcrafts/ui/shadow";
import React from "react";
import { createRoot, type Root } from "react-dom/client";
import App from "@/App";
import { PipelineOperationProvider } from "@/components/viewer/PipelineOperationProvider";
import { HostTheme, useTheme } from "@/hooks/useTheme";
import { MountOptsRoot } from "@/lib/MountOptsRoot";
import type { MolvisSurface, MountOpts } from "@/lib/mount-opts";
import { MountOptsStore } from "@/lib/mount-opts-store";

function MountTheme({
  host,
  theme,
  children,
}: {
  host?: HTMLElement;
  theme?: "light" | "dark";
  children: React.ReactNode;
}) {
  const readHost = React.useCallback(() => {
    if (theme || !host) return theme;
    const scheme = getComputedStyle(host).colorScheme;
    if (scheme === "light" || scheme === "dark") return scheme;
    const light = host
      .closest("[data-jp-theme-light]")
      ?.getAttribute("data-jp-theme-light");
    if (light === "true") return "light";
    if (light === "false") return "dark";
    return undefined;
  }, [host, theme]);
  const subscribe = React.useCallback(
    (notify: () => void) => {
      const observer = new MutationObserver(notify);
      for (let node = host; node; node = node.parentElement ?? undefined) {
        observer.observe(node, {
          attributes: true,
          attributeFilter: ["class", "style", "data-jp-theme-light"],
        });
      }
      return () => observer.disconnect();
    },
    [host],
  );
  const inherited = React.useSyncExternalStore(subscribe, readHost);
  return <HostTheme.Provider value={inherited}>{children}</HostTheme.Provider>;
}

function PageTheme({
  scope,
  root,
  children,
}: {
  root: HTMLElement;
  scope: Document | ShadowRoot;
  children: React.ReactNode;
}) {
  const { theme, providerTheme } = useTheme();
  React.useLayoutEffect(() => {
    root.style.colorScheme = theme;
    window.dispatchEvent(new Event("molvis:theme-change"));
    return () => {
      root.style.removeProperty("color-scheme");
    };
  }, [root, theme]);
  React.useLayoutEffect(() => {
    if (!(scope instanceof Document)) return;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(createCSSRuleFromTheme("body", providerTheme));
    scope.adoptedStyleSheets = [...scope.adoptedStyleSheets, sheet];
    return () => {
      scope.adoptedStyleSheets = scope.adoptedStyleSheets.filter(
        (item) => item !== sheet,
      );
    };
  }, [scope, providerTheme]);

  return scope instanceof ShadowRoot ? (
    <FluentShadowRoot root={scope} theme={providerTheme}>
      {children}
    </FluentShadowRoot>
  ) : (
    <FluentProvider style={{ height: "100%" }} theme={providerTheme}>
      {children}
    </FluentProvider>
  );
}

/** Extra options for the host integration (not consumed by React tree). */
export interface MountHostOpts extends MountOpts {
  /**
   * Host color mode when the user has no saved preference. Omit to follow the system.
   */
  theme?: "light" | "dark";
  /**
   * Called with the engine each time the viewer mounts one, and with `null`
   * when it is torn down. Hosts that talk to the engine directly use it —
   * the VS Code webview attaches its file/settings/save bridge here.
   */
  onAppChange?: (app: Molvis | null) => void;
  /**
   * Called when the user asks for a different surface from inside the canvas.
   *
   * Supplying this takes ownership of the surface bit: the host **must**
   * complete the round trip by calling {@link MountedApp.setOpts} with the new
   * surface, or the affordance does nothing. Omit it and the mount keeps the
   * bit itself, applying the change directly.
   */
  onSurfaceChange?: (surface: MolvisSurface) => void;
  /**
   * Offered the workspace URIs of a drag before the shell reads
   * `dataTransfer`. A webview cannot read a workspace file, so a drag from the
   * host's file explorer arrives as `text/uri-list` with no `File` behind it
   * and only the host can load it. Return `true` to claim the drop; the shell
   * then skips its own path so one drag is never loaded twice.
   */
  onDropUris?: (uris: string[]) => boolean;
}

/** Result of {@link mountMolvisApp}, allowing the host to tear down. */
export interface MountedApp {
  dispose(): void;
  /**
   * Change the mount options of the running app — the host's half of the
   * surface round trip. A no-op after {@link MountedApp.dispose}.
   */
  setOpts(next: Partial<MountOpts>): void;
}

// Notebook embeds rarely call `dispose()`. We track mounts on a WeakMap
// keyed by host element and watch document mutations: when a host (or one
// of its ancestors — VSCode replaces the cell output wrapper, not the
// host directly) is detached from the document, we tear down its Babylon
// engine. Without this, every cell re-execution leaks a WebGL context +
// 60 fps render loop.
export const documentMountSelector = "#root[data-molvis-document]";
const HOST_ATTR = "data-molvis-mount";
const mountedApps = new WeakMap<HTMLElement, MountedApp>();
let removalObserver: MutationObserver | null = null;

function disposeIfTracked(host: HTMLElement): void {
  const mounted = mountedApps.get(host);
  if (!mounted) return;
  mounted.dispose();
}

function disposeRemovedSubtree(node: Node): void {
  if (!(node instanceof HTMLElement) || node.isConnected) return;
  disposeIfTracked(node);
  if (typeof node.querySelectorAll === "function") {
    node
      .querySelectorAll<HTMLElement>(`[${HOST_ATTR}]`)
      .forEach(disposeIfTracked);
  }
}

function ensureRemovalObserver(): void {
  if (removalObserver) return;
  if (typeof document === "undefined" || !document.body) return;
  removalObserver = new MutationObserver((mutations) => {
    for (const m of mutations) {
      m.removedNodes.forEach(disposeRemovedSubtree);
    }
  });
  removalObserver.observe(document.body, { childList: true, subtree: true });
}

/**
 * The standalone page and VS Code mark their document mount in HTML. All
 * other hosts own only their shadow tree, including its theme and portals.
 *
 * Mounting twice on the same host disposes the previous mount first.
 * Detaching the host from the document (via parent removal) auto-disposes
 * via a MutationObserver.
 */
export function mountMolvisApp(
  host: HTMLElement,
  opts: MountHostOpts = {},
): MountedApp {
  disposeIfTracked(host);

  const useShadow = !host.matches(documentMountSelector);

  let mountTarget: HTMLElement;
  let scope: ShadowRoot | Document = host.ownerDocument;

  if (useShadow) {
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    if (!host.style.width) host.style.width = "100%";
    if (!host.style.height) host.style.height = "100%";
    if (!host.style.display) host.style.display = "block";
    // Percentage heights inside a shadow root don't reliably resolve
    // against the host, so the wrapper below anchors with `inset:0`
    // and needs the host to be a positioned containing block.
    if (getComputedStyle(host).position === "static") {
      host.style.position = "relative";
    }

    const wrapper = host.ownerDocument.createElement("div");
    wrapper.style.cssText =
      "position:absolute;inset:0;overflow:hidden;display:grid;grid-template: minmax(0,1fr) / minmax(0,1fr);";
    shadow.appendChild(wrapper);
    scope = shadow;
    mountTarget = wrapper;
  } else {
    mountTarget = host;
  }

  // The options are state from here on, not the caller's literal: a host can
  // patch them through `setOpts` and the tree re-renders. Composing the
  // fallback here — rather than inside `MountOptsRoot` — keeps the question of
  // who owns the surface in exactly one place.
  const store = new MountOptsStore(opts);
  const onSurfaceChange =
    opts.onSurfaceChange ??
    ((surface: MolvisSurface) => store.patch({ surface }));

  const root: Root = createRoot(mountTarget);
  root.render(
    <React.StrictMode>
      <MountTheme host={useShadow ? host : undefined} theme={opts.theme}>
        <PageTheme
          scope={scope}
          root={useShadow ? mountTarget : host.ownerDocument.documentElement}
        >
          <MountOptsRoot store={store}>
            <PipelineOperationProvider>
              <App
                onAppChange={opts.onAppChange}
                onSurfaceChange={onSurfaceChange}
                onDropUris={opts.onDropUris}
              />
            </PipelineOperationProvider>
          </MountOptsRoot>
        </PageTheme>
      </MountTheme>
    </React.StrictMode>,
  );

  host.setAttribute(HOST_ATTR, "");
  ensureRemovalObserver();

  const mounted: MountedApp = {
    dispose() {
      if (mountedApps.get(host) !== mounted) return;
      mountedApps.delete(host);
      host.removeAttribute(HOST_ATTR);
      root.unmount();
      // Unmount first: closing the store before teardown would let a
      // subscriber read a closed store mid-unmount.
      store.close();
      if (useShadow && host.shadowRoot) {
        host.shadowRoot.replaceChildren();
      }
    },
    setOpts(next: Partial<MountOpts>) {
      store.patch(next);
    },
  };
  mountedApps.set(host, mounted);
  return mounted;
}
