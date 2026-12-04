/**
 * Global registry to keep context menus mutually exclusive.
 * Only one context menu owner can stay active at a time.
 */
class ContextMenuRegistry {
  private activeOwner: object | null = null;
  private activeHide: (() => void) | null = null;

  public activate(owner: object, hide: () => void): void {
    if (this.activeOwner && this.activeOwner !== owner && this.activeHide) {
      this.activeHide();
    }

    this.activeOwner = owner;
    this.activeHide = hide;
  }

  public deactivate(owner: object): void {
    if (this.activeOwner !== owner) {
      return;
    }
    this.activeOwner = null;
    this.activeHide = null;
  }
}

export const contextMenuRegistry = new ContextMenuRegistry();
