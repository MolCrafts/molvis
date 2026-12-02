import type { Checkbox } from "@fluentui/web-components/checkbox/class.js";
import type { TextInput } from "@fluentui/web-components/text-input/class.js";
import { anchorSketchPopup, sketchCommandHint } from "./command_menu";
import { sketchField } from "./sketch_dialog";

/** A sketch document stores finite drawing coordinates and six-digit RGB colors. */
export function sketchValue(
  name: string,
  value: string,
  kind: "number" | "color",
  min = -Infinity,
  max = Infinity,
) {
  const input = document.createElement("fluent-text-input") as TextInput;
  input.setAttribute("appearance", "underline");
  input.setAttribute("aria-label", name);
  input.value = value;
  input.required = true;
  if (kind === "number") input.inputMode = "decimal";
  if (kind === "color") {
    const swatch = document.createElement("span");
    swatch.slot = "start";
    swatch.className = "molvis-sketch-swatch";
    swatch.ariaHidden = "true";
    swatch.style.backgroundColor = value;
    input.append(swatch);
    input.addEventListener("input", () => {
      if (/^#[0-9a-f]{6}$/i.test(input.value))
        swatch.style.backgroundColor = input.value;
    });
  }
  const validate = () => {
    const text = input.value.trim();
    const number = Number(text);
    const valid =
      kind === "color"
        ? /^#[0-9a-f]{6}$/i.test(text)
        : /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(text) &&
          Number.isFinite(number) &&
          number >= min &&
          number <= max;
    const message = valid
      ? ""
      : kind === "color"
        ? `Enter ${name} as #RRGGBB.`
        : `Enter a finite number for ${name}.${Number.isFinite(min) ? ` Minimum ${min}.` : ""}${Number.isFinite(max) ? ` Maximum ${max}.` : ""}`;
    input.setCustomValidity(message);
    input.ariaInvalid = String(!valid);
    return valid;
  };
  input.addEventListener("input", validate);
  input.addEventListener("change", (event) => {
    if (!validate()) {
      event.stopImmediatePropagation();
      input.reportValidity();
    }
  });
  return input;
}

/** Fluent 3.2.5 TextArea reapplies its default slot on the first frame after
 * connection. Accept input once that initialization has finished. */
export function activateSketchTextArea(input: HTMLElement, focus?: () => void) {
  input.hidden = true;
  requestAnimationFrame(() => {
    input.hidden = false;
    if (input.isConnected) focus?.();
  });
}

/** The option bars keep the color itself visible while its editor is closed. */
export function sketchColorChoice(
  name: string,
  value: string,
  change: (value: string) => void,
  override?: { enabled: boolean; change: (enabled: boolean) => void },
) {
  const element = document.createElement("span");
  element.className = "molvis-color-choice";
  const trigger = document.createElement(
    override ? "fluent-menu-button" : "fluent-button",
  );
  trigger.setAttribute("size", "small");
  trigger.toggleAttribute("icon-only", !override);
  trigger.setAttribute("aria-haspopup", "dialog");
  const hint = sketchCommandHint(trigger, name);
  const swatch = document.createElement("span");
  swatch.className = "molvis-sketch-swatch";
  trigger.append(swatch);
  const popup = document.createElement("div");
  popup.className = "molvis-color-popup";
  popup.popover = "auto";
  popup.setAttribute("role", "dialog");
  popup.setAttribute("aria-label", name);
  popup.id = `${trigger.id}-editor`;
  trigger.setAttribute("aria-controls", popup.id);
  anchorSketchPopup(trigger, popup, hint);
  const input = sketchValue(name, value, "color");
  const useDefault = override
    ? (document.createElement("fluent-checkbox") as Checkbox)
    : undefined;
  if (useDefault && override) {
    const field = sketchField("Use element color", useDefault);
    field.setAttribute("label-position", "after");
    useDefault.addEventListener("change", () =>
      override.change(!useDefault.checked),
    );
    popup.append(field);
  }
  popup.append(sketchField("Hex color", input));
  function update(next: string, enabled = true) {
    swatch.style.backgroundColor = next;
    if (!input.matches(":focus-within")) input.value = next;
    if (useDefault) useDefault.checked = !enabled;
    input.disabled = !enabled;
  }
  update(value, override?.enabled);
  input.addEventListener("change", () => {
    update(input.value);
    change(input.value);
  });
  trigger.addEventListener("click", () => {
    popup.togglePopover();
    if (popup.matches(":popover-open")) (useDefault ?? input).focus();
  });
  popup.addEventListener("toggle", () =>
    trigger.setAttribute(
      "aria-expanded",
      String(popup.matches(":popover-open")),
    ),
  );
  popup.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      popup.hidePopover();
      trigger.focus();
    }
  });
  element.append(trigger, hint, popup);
  return { element, update };
}
