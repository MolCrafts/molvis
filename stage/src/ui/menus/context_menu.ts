import type { MenuItem } from "../../mode/types";
import { StageElement } from "../element_base";

function commandList(items: readonly MenuItem[], label: string): HTMLElement {
  const list = document.createElement("fluent-menu-list");
  list.setAttribute("role", "menu");
  list.setAttribute("aria-label", label);
  for (const item of items) {
    if (item.type === "separator") {
      list.append(document.createElement("fluent-divider"));
      continue;
    }
    if (item.type === "label") {
      const heading = document.createElement("span");
      heading.textContent = item.title;
      list.append(heading);
      continue;
    }
    const command = document.createElement("fluent-menu-item");
    command.textContent = item.title;
    command.toggleAttribute("disabled", !!item.disabled);
    if (item.type === "folder") {
      const submenu = commandList(item.items, item.title);
      submenu.slot = "submenu";
      command.append(submenu);
    } else {
      if (item.checked !== undefined) {
        command.setAttribute("role", "menuitemcheckbox");
        command.toggleAttribute("checked", item.checked);
      }
      if (item.shortcut) {
        const shortcut = document.createElement("span");
        shortcut.slot = "end";
        shortcut.textContent = item.shortcut;
        command.append(shortcut);
      }
      command.addEventListener("change", () => item.action());
    }
    list.append(command);
  }
  return list;
}

/** Positions the stage commands at the scene hit; Fluent owns menu navigation. */
export class MolvisContextMenu extends StageElement {
  private trigger: HTMLElement | null = null;

  private readonly size = new ResizeObserver(() => this.place());
  private x = 0;
  private y = 0;

  public show(x: number, y: number, items: MenuItem[]): void {
    const root = this.getRootNode();
    const focus = (root instanceof ShadowRoot ? root : this.ownerDocument)
      .activeElement;
    this.trigger = focus instanceof HTMLElement ? focus : null;
    const list = commandList(items, "Stage commands");
    this.replaceChildren(list);
    this.hidden = false;
    this.x = x;
    this.y = y;
    this.size.observe(this);
    this.place();
    list.focus({ preventScroll: true });
  }

  private place(): void {
    const rect = this.getBoundingClientRect();
    const bounds = this.parentElement?.getBoundingClientRect();
    if (!bounds) return;
    this.style.left = `${Math.max(0, Math.min(this.x - bounds.left, bounds.width - rect.width))}px`;
    this.style.top = `${Math.max(0, Math.min(this.y - bounds.top, bounds.height - rect.height))}px`;
  }

  disconnectedCallback(): void {
    this.size.disconnect();
  }

  public hide(): void {
    if (this.matches(":focus-within")) this.trigger?.focus();
    this.size.disconnect();
    this.trigger = null;
    this.hidden = true;
    this.replaceChildren();
  }
}
