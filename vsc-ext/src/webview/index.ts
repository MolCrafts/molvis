import { productHeader } from "@molcrafts/molvis-core/native-chrome";
import { observeNativeTheme } from "@molcrafts/molvis-core/native-theme";
import { createNativeErrorBar } from "@molcrafts/ui/native-error";
import "@fluentui/web-components/spinner/define.js";

const releaseDocumentTheme = observeNativeTheme(document.documentElement);
window.addEventListener("beforeunload", releaseDocumentTheme);

const container = document.getElementById("molvis-container");
if (!container) {
  throw new Error("Missing container");
}

container.before(productHeader());
const loading = document.getElementById("molvis-loading");
const label = loading?.querySelector<HTMLElement>(".molvis-loading__label");

function showLoading(text: string): void {
  if (!loading) return;
  if (label) label.textContent = text;
  // Busy over a live scene dims it; boot (opaque) still covers a blank canvas.
  loading.classList.add("molvis-loading--busy");
  loading.classList.remove("molvis-loading--hidden");
}

function hideLoading(): void {
  if (!loading) return;
  loading.classList.add("molvis-loading--hidden");
}

// Defer the heavy `@molcrafts/molvis-stage` chunk (WebGL engine + WASM, tens of MB) so the
// loading overlay above paints first. `bootstrapWebview` lives behind a dynamic
// import, so the entry chunk stays tiny and the browser can render the spinner
// before it starts fetching/parsing/compiling the viewer. The double rAF yields
// a frame to guarantee that first paint lands before the import kicks off.
requestAnimationFrame(() => {
  requestAnimationFrame(() => {
    import("./controller")
      .then(({ bootstrapWebview }) => {
        bootstrapWebview(container, {
          onReady: hideLoading,
          // A large file parses and builds for seconds after the engine is
          // up. Reuse the same overlay so the wait reads as progress instead
          // of an empty scene.
          onBusy: (text) => (text === null ? hideLoading() : showLoading(text)),
        });
      })
      .catch((error: unknown) => {
        loading?.classList.remove("molvis-loading--hidden");
        loading?.replaceChildren(
          createNativeErrorBar({
            sentence: "Could not open MolVis.",
            detail: error instanceof Error ? error.message : String(error),
          }),
        );
        console.error(error);
      });
  });
});
