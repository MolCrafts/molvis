import {
  documentMountSelector,
  type MountedApp,
  type MountHostOpts,
  mountMolvisApp,
} from "@/lib/mount";
import { applyAssetPublicPath } from "./public-path";

applyAssetPublicPath();

import { readMountOptsFromHost, readMountOptsFromUrl } from "@/lib/mount-opts";
import { registerMolvisServiceWorker } from "@/lib/pwa";

declare global {
  interface Window {
    /**
     * Programmatic mount entry exposed for inline-embedded hosts (Jupyter
     * notebook, marimo, etc.). The Python `_repr_mimebundle_` writes a
     * `<script>` that calls `window.MolvisApp.mount(el, opts)` after
     * loading this bundle.
     */
    MolvisApp?: {
      mount(host: HTMLElement, opts?: MountHostOpts): MountedApp;
    };
  }
}

if (typeof window !== "undefined") {
  window.MolvisApp = { mount: mountMolvisApp };
}

// A notebook may have its own #root. Only the standalone document opts into
// automatic mounting, URL options and service worker registration.
if (typeof document !== "undefined") {
  const rootEl = document.querySelector<HTMLElement>(documentMountSelector);
  if (rootEl) {
    const themeParam = new URLSearchParams(window.location.search).get("theme");
    mountMolvisApp(rootEl, {
      ...readMountOptsFromUrl(),
      ...readMountOptsFromHost(),
      theme:
        themeParam === "light" || themeParam === "dark"
          ? themeParam
          : undefined,
    });
    void registerMolvisServiceWorker();
  }
}
