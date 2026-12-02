import type { Button } from "@fluentui/web-components/button/class.js";
import type { Dialog } from "@fluentui/web-components/dialog/class.js";

/** Both Sketch property sheets live in the composer's themed subtree. */
export function sketchDialog(host: HTMLElement, name: string) {
  const dialog = document.createElement("fluent-dialog") as Dialog;
  dialog.setAttribute("aria-label", name);
  const body = document.createElement("fluent-dialog-body");
  const heading = document.createElement("h2");
  heading.slot = "title";
  heading.textContent = name;
  const actions = document.createElement("div");
  actions.slot = "action";
  body.append(heading, actions);
  dialog.append(body);
  host.append(dialog);
  dialog.addEventListener("toggle", (event) => {
    if (event instanceof CustomEvent && event.detail.newState === "closed")
      dialog.remove();
  });
  const action = (label: string, run: () => void, primary = false) => {
    const button = document.createElement("fluent-button") as Button;
    button.textContent = label;
    if (primary) button.setAttribute("appearance", "primary");
    button.addEventListener("click", run);
    actions.append(button);
    return button;
  };
  action("Cancel", () => dialog.hide());
  return { dialog, body, action };
}

export function sketchField(name: string, input: HTMLElement) {
  const field = document.createElement("fluent-field");
  const label = document.createElement("label");
  label.slot = "label";
  label.textContent = name;
  input.setAttribute("aria-label", name);
  input.slot = "input";
  if (
    input.localName === "fluent-text-input" ||
    input.localName === "fluent-textarea"
  ) {
    const caption = document.createElement("span");
    caption.textContent = name;
    if (input.localName === "fluent-textarea") caption.slot = "label";
    input.prepend(caption);
    field.append(input);
  } else field.append(label, input);
  return field;
}
