import type { MolvisApp as Molvis } from "../../app";
import type { MenuItem, SceneHit } from "../../mode/types";
import type { MolvisContextMenu } from "./context_menu";
import { contextMenuRegistry } from "./registry";

export interface ContextMenuHostOptions {
  /** Clicks on these targets do not dismiss the menu (e.g. ViewPanel chrome). */
  ignoreCloseTargets?: () => Iterable<EventTarget>;
}

export interface ContextMenuShowOptions {
  hit?: SceneHit | null;
}

/**
 * Single owner of floating context-menu lifecycle: mount, resolve, wrap,
 * registry mutual exclusion, document dismiss, and basic keyboard nav.
 */
export class ContextMenuHost {
  private menu: MolvisContextMenu | null = null;
  private isVisible_ = false;
  private onCloseCallback: (() => void) | null = null;

  private readonly boundHandleDocumentClick: (e: MouseEvent) => void;
  private readonly boundHandleKeyDown: (e: KeyboardEvent) => void;

  constructor(
    private readonly app: Molvis,
    private readonly menuId: string,
    private readonly options: ContextMenuHostOptions = {},
  ) {
    this.boundHandleDocumentClick = this.handleDocumentClick.bind(this);
    this.boundHandleKeyDown = this.handleKeyDown.bind(this);
  }

  get isVisible(): boolean {
    return this.isVisible_;
  }

  public setOnCloseCallback(callback: (() => void) | null): void {
    this.onCloseCallback = callback;
  }

  public show(
    x: number,
    y: number,
    items: readonly MenuItem[],
    options?: ContextMenuShowOptions,
  ): boolean {
    if (this.app.config.ui?.showContextMenu === false) {
      return false;
    }

    const resolved = this.app.resolveContextMenuItems({
      menuId: this.menuId,
      hit: options?.hit ?? null,
      items,
    });
    if (!hasAction(resolved)) {
      return false;
    }

    if (!this.menu?.isConnected) {
      this.menu = document.createElement(
        "molvis-context-menu",
      ) as MolvisContextMenu;
      this.app.uiContainer.append(this.menu);
    }

    contextMenuRegistry.activate(this, () => this.hide());
    this.menu.show(x, y, this.wrapMenuItems(resolved));
    this.isVisible_ = true;
    this.addDocumentListeners();
    return true;
  }

  public hide(): void {
    this.removeDocumentListeners();

    if (this.menu) {
      this.menu.hide();
    }

    const wasVisible = this.isVisible_;
    this.isVisible_ = false;
    contextMenuRegistry.deactivate(this);

    if (wasVisible && this.onCloseCallback) {
      this.onCloseCallback();
    }
  }

  public toggle(
    x: number,
    y: number,
    items: readonly MenuItem[],
    options?: ContextMenuShowOptions,
  ): boolean {
    if (this.isVisible_) {
      this.hide();
      return false;
    }
    return this.show(x, y, items, options);
  }

  public dispose(): void {
    this.removeDocumentListeners();
    contextMenuRegistry.deactivate(this);
    if (this.menu) {
      this.menu.remove();
      this.menu = null;
    }
    this.isVisible_ = false;
  }

  private wrapMenuItems(items: MenuItem[]): MenuItem[] {
    return items.map((item) => {
      if (item.type === "folder") {
        return {
          ...item,
          items: this.wrapMenuItems(item.items),
        };
      }
      if (item.type !== "button") {
        return item;
      }
      if (item.disabled) {
        return item;
      }

      const originalAction = item.action;
      return {
        ...item,
        action: () => {
          try {
            originalAction();
          } finally {
            this.hide();
          }
        },
      };
    });
  }

  private handleDocumentClick(e: MouseEvent): void {
    if (!this.isVisible_ || !this.menu) return;
    // Only primary-button clicks dismiss (not right-button / aux).
    if (typeof e.button === "number" && e.button !== 0) return;

    const path = e.composedPath();
    if (path.includes(this.menu)) return;

    const ignore = this.options.ignoreCloseTargets?.() ?? [];
    for (const target of ignore) {
      if (path.includes(target)) return;
    }

    this.hide();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.isVisible_) return;

    if (e.key === "Escape" && !e.defaultPrevented) {
      this.hide();
      e.preventDefault();
    }
  }

  private addDocumentListeners(): void {
    // Left-click outside dismisses. Do **not** listen for `contextmenu` —
    // the next right-click is owned by the mode (reopen at new hit); a
    // capture listener here closed the just-opened menu and forced a second
    // right-click to open anything.
    document.addEventListener("click", this.boundHandleDocumentClick, true);
    document.addEventListener("keydown", this.boundHandleKeyDown);
  }

  private removeDocumentListeners(): void {
    document.removeEventListener("click", this.boundHandleDocumentClick, true);
    document.removeEventListener("keydown", this.boundHandleKeyDown);
  }
}

function hasAction(items: readonly MenuItem[]): boolean {
  for (const item of items) {
    if (item.type === "button" && !item.disabled) return true;
    if (item.type === "folder" && !item.disabled && hasAction(item.items)) {
      return true;
    }
  }
  return false;
}
