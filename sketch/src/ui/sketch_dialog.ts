import type { Button } from "@fluentui/web-components/button/class.js";
import type { Dialog } from "@fluentui/web-components/dialog/class.js";
import type { TextInput } from "@fluentui/web-components/text-input/class.js";
import { createNativeErrorBar } from "@molcrafts/ui/native-error";
import type { SmilesDialog } from "./smiles_commands";

/** Sketch property sheets live in the composer's themed subtree. */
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

export function showSmilesDialog(host: HTMLElement, options: SmilesDialog) {
  const { dialog, body, action } = sketchDialog(
    host,
    "insert" in options ? "Insert SMILES" : "Copy SMILES",
  );
  const input = document.createElement("fluent-text-input") as TextInput;
  input.spellcheck = false;
  input.autocapitalize = "off";
  input.setAttribute("autofocus", "");
  const failure = document.createElement("div");
  const report = (sentence: string, error: unknown) =>
    failure.replaceChildren(
      createNativeErrorBar({
        sentence,
        detail: error instanceof Error ? error.message : String(error),
      }),
    );
  if ("insert" in options) {
    const submit = () => {
      try {
        options.insert(input.value);
        dialog.hide();
      } catch (error) {
        report("Could not insert SMILES.", error);
        input.focus();
      }
    };
    action("Insert", submit, true);
    input.addEventListener("keydown", (event) => {
      if (event.key === "Enter" && !event.isComposing) {
        event.preventDefault();
        submit();
      }
    });
  } else {
    report(
      options.text
        ? "Select and copy the SMILES manually."
        : "Could not write SMILES.",
      options.error,
    );
    input.readOnly = true;
    input.value = options.text ?? "";
    if (options.text)
      dialog.addEventListener("toggle", () => input.select(), { once: true });
  }
  if ("insert" in options || options.text)
    body.append(sketchField("SMILES", input));
  body.append(failure);
  dialog.show();
}
