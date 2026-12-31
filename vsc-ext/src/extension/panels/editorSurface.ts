import {
  type HostToWebviewMessage,
  PAGE_SURFACES,
  type PageSurface,
} from "../../protocol";
import type { DefaultViewer } from "../configuration";

/** One custom editor tab's surface, shared by its HTML, init and live updates. */
export class EditorSurface {
  private surface: PageSurface;

  constructor(
    viewer: DefaultViewer,
    private readonly send: (message: HostToWebviewMessage) => void,
  ) {
    this.surface = viewer === "page" ? "full" : "canvas";
  }

  get current(): PageSurface {
    return this.surface;
  }

  setSurface(next: PageSurface): void {
    // Only embed known values from the webview in subsequent HTML.
    if (next === this.surface || !PAGE_SURFACES.includes(next)) return;
    this.surface = next;
    this.send({ type: "setSurface", surface: next });
  }
}
