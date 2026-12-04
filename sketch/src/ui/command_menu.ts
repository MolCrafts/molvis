import { toolIcon } from "./tool_icons";

export function sketchCommandHint(
  control: HTMLElement,
  label: string,
  shortcut?: string,
) {
  const name = shortcut ? `${label} (${shortcut})` : label;
  control.id = `sketch-command-${crypto.randomUUID()}`;
  control.setAttribute("role", "button");
  control.setAttribute("aria-label", name);
  control.setAttribute("appearance", "subtle");
  const tooltip = document.createElement("fluent-tooltip");
  // Fluent defaults to an auto popover. A hint can open without dismissing the command menu.
  tooltip.popover = "hint";
  tooltip.setAttribute("anchor", control.id);
  tooltip.textContent = name;
  return tooltip;
}

export function createSketchCommandMenu(label: string, icon: "theme" | "more") {
  const menu = document.createElement("fluent-menu");
  const trigger = document.createElement("fluent-button");
  trigger.append(toolIcon(icon));
  trigger.slot = "trigger";
  trigger.setAttribute("icon-only", "");
  trigger.setAttribute("size", "small");
  const list = document.createElement("fluent-menu-list");
  list.setAttribute("role", "menu");
  list.setAttribute("aria-label", label);
  const hint = sketchCommandHint(trigger, label);
  anchorSketchPopup(trigger, list, hint);
  menu.append(trigger, list);
  return { menu, list, hint };
}

export function anchorSketchPopup(
  trigger: HTMLElement,
  popup: HTMLElement,
  hint: HTMLElement,
) {
  // Fluent Tooltip sets an inline anchor-name on its trigger. Give the
  // menu list and tooltip the same anchor so both open beside the button.
  trigger.style.anchorName = `--${trigger.id}`;
  popup.style.positionAnchor = trigger.style.anchorName;
  popup.addEventListener("beforetoggle", (event) => {
    if ((event as ToggleEvent).newState === "open") hint.hidePopover();
  });
  hint.addEventListener("beforetoggle", (event) => {
    if (
      (event as ToggleEvent).newState === "open" &&
      popup.matches(":popover-open")
    )
      event.preventDefault();
  });
}
