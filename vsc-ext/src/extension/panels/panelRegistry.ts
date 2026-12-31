import type { PanelHandle, PanelRegistry, WebviewPanelMeta } from "../types";
import { sendToWebview } from "./webview";

/**
 * In-memory registry for active webview panels and their reload metadata.
 * Accepts both `WebviewPanel` and `WebviewView` via the {@link PanelHandle}
 * structural type so a single broadcast path serves all surfaces.
 */
export class InMemoryPanelRegistry implements PanelRegistry {
  private readonly panels = new Map<PanelHandle, WebviewPanelMeta>();

  public register(panel: PanelHandle, meta: WebviewPanelMeta): void {
    this.panels.set(panel, meta);
  }

  public unregister(panel: PanelHandle): void {
    this.panels.delete(panel);
  }

  /** Resolve focus once, before an asynchronous command can change it. */
  private get active() {
    for (const [panel, meta] of this.panels) {
      if (panel.active && panel.visible) return { panel, meta };
    }
    return undefined;
  }

  public async saveActive(): Promise<void> {
    const target = this.active;
    if (target)
      await sendToWebview(target.panel.webview, { type: "triggerSave" });
  }

  public async reloadActive(): Promise<void> {
    const target = this.active;
    if (!target) return;
    const { panel, meta } = target;
    if (meta.reload) return meta.reload();
    panel.webview.html = meta.getHtml();
  }

  public getRegisteredViewTypes(): readonly string[] {
    const types: string[] = [];
    for (const [panel, meta] of this.panels) {
      // Prefer explicit viewType in meta (used by WebviewView providers);
      // fall back to the panel's own viewType (WebviewPanel).
      const vt = meta.viewType ?? (panel as { viewType?: string }).viewType;
      if (vt) types.push(vt);
    }
    return types;
  }

  public async forEachVisible(
    callback: (
      panel: PanelHandle,
      meta: WebviewPanelMeta,
    ) => Promise<void> | void,
  ): Promise<void> {
    for (const [panel, meta] of this.panels) {
      if (panel.visible) {
        await callback(panel, meta);
      }
    }
  }

  public async visitPanels(
    callback: (
      panel: PanelHandle,
      meta: WebviewPanelMeta,
    ) => Promise<void> | void,
  ): Promise<void> {
    for (const [panel, meta] of this.panels) {
      await callback(panel, meta);
    }
  }
}
