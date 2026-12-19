import type { Checkbox } from "@fluentui/web-components/checkbox/class.js";
import type { Dropdown } from "@fluentui/web-components/dropdown/class.js";
import type { TextInput } from "@fluentui/web-components/text-input/class.js";
import type { TextArea } from "@fluentui/web-components/textarea/class.js";
import type { ToggleButton } from "@fluentui/web-components/toggle-button/class.js";
import { createNativeErrorBar } from "@molcrafts/ui/native-error";
import {
  ANNOTATION_CORNERS,
  type AnnotationCorner,
  type AnnotationLabel,
  annotationLabel,
  DEFAULT_ANNOTATION_FILL,
  DEFAULT_ANNOTATION_RADIUS,
  DEFAULT_ANNOTATION_STROKE,
  DEFAULT_BRACKET_LABEL,
  DEFAULT_TEXT_ANNOTATION,
  type SketchAnnotation,
  withAnnotationLabel,
} from "../annotations";
import type { SketchRenderTheme } from "../board/sketch_renderer";
import { sketchCommandHint } from "./command_menu";
import { sketchField } from "./sketch_dialog";
import { toolIcon } from "./tool_icons";
import {
  activateSketchTextArea,
  sketchColorChoice,
  sketchValue,
} from "./value_field";

export const BRACKET_CHOICES = [
  { id: "square", name: "Square brackets" },
  { id: "round", name: "Parentheses" },
  { id: "curly", name: "Curly braces" },
  { id: "none", name: "No brackets" },
] as const;

/** The placement defaults and an existing object use the same properties form. */
export function renderFigureProperties(
  host: HTMLElement,
  item: SketchAnnotation,
  editPosition: boolean,
  theme: SketchRenderTheme,
  apply: (item: SketchAnnotation) => void,
  corner: AnnotationCorner,
): void {
  const commit = (next: SketchAnnotation) => {
    item = next;
    apply(next);
  };
  const form = document.createElement("form");

  function section(title: string) {
    const heading = document.createElement("h3");
    heading.textContent = title;
    const fields = document.createElement("div");
    fields.className = "molvis-figure-fields";
    form.append(heading, fields);
    return fields;
  }
  let fields = section("Labels");
  const error = document.createElement("div");

  function field(name: string, control: HTMLElement) {
    fields.append(sketchField(name, control));
  }

  function number(name: string, value: number, min?: number, affix?: string) {
    const input = sketchValue(
      name,
      String(Number(value.toFixed(4))),
      "number",
      min,
    );

    if (affix) {
      const prefix = document.createElement("span");
      prefix.className = "molvis-geometry-affix";
      prefix.textContent = affix;
      prefix.slot = affix === "°" ? "end" : "start";
      input.append(prefix);
    }
    if (affix && item.locked) input.disabled = true;
    if (affix && affix !== "°") {
      const caption = document.createElement("span");
      caption.className = "molvis-sketch-visually-hidden";
      caption.textContent = name;
      input.prepend(caption);
      fields.append(input);
    } else field(name, input);
    return input;
  }

  function color(name: string, value: string) {
    const input = sketchValue(name, value, "color");
    field(name, input);
    return input;
  }

  function checkbox(name: string, checked: boolean) {
    const input = document.createElement("fluent-checkbox") as Checkbox;
    input.checked = checked;
    field(name, input);
    return input;
  }

  function choice<T extends string>(
    name: string,
    options: readonly { id: T; name: string }[],
    value: T,
  ) {
    const dropdown = document.createElement("fluent-dropdown") as Dropdown;
    dropdown.setAttribute("appearance", "transparent");
    const list = document.createElement("fluent-listbox");
    for (const option of options) {
      const row = document.createElement("fluent-option");
      row.textContent = option.name;
      row.setAttribute("value", option.id);
      row.toggleAttribute("selected", option.id === value);
      list.append(row);
    }
    dropdown.append(list);
    field(name, dropdown);
    return dropdown;
  }

  const shape = item.kind === "text" ? undefined : item;
  const filledShape =
    item.kind === "rectangle" || item.kind === "ellipse" ? item : undefined;
  let currentLabel = {
    ...(item.kind === "bracket"
      ? DEFAULT_BRACKET_LABEL
      : DEFAULT_TEXT_ANNOTATION.label),
    text: "",
    ...annotationLabel(item, corner),
  };
  let textInput: TextArea | undefined;
  const cornerFields = new Map<AnnotationCorner, TextInput>();
  if (item.kind === "bracket") {
    for (const key of [
      "topLeft",
      "topRight",
      "bottomLeft",
      "bottomRight",
    ] as const) {
      const name = key.replace(/([A-Z])/g, " $1").toLowerCase();
      const input = document.createElement("fluent-text-input") as TextInput;
      input.setAttribute("appearance", "underline");
      input.value = annotationLabel(item, key)?.text ?? "";
      const label = name[0].toUpperCase() + name.slice(1);
      const caption = document.createElement("span");
      caption.className = "molvis-sketch-visually-hidden";
      caption.textContent = label;
      input.prepend(caption);
      input.placeholder = label;
      fields.append(input);
      cornerFields.set(key, input);
    }
  } else if (editPosition || item.kind !== "text") {
    textInput = document.createElement("fluent-textarea") as TextArea;
    textInput.setAttribute("appearance", "filled-lighter");
    textInput.textContent = currentLabel.text;
    textInput.required = item.kind === "text";
    field(item.kind === "text" ? "Text" : "Label", textInput);
    fields.lastElementChild?.classList.add("molvis-figure-wide");
  }
  const fontRow = document.createElement("div");
  fontRow.className = "molvis-figure-font molvis-figure-wide";
  fields.append(fontRow);
  const labelFields = fields;
  fields = fontRow;
  const family = choice(
    "Font",
    [
      { id: "sans-serif", name: "Sans serif" },
      { id: "serif", name: "Serif" },
      { id: "monospace", name: "Monospace" },
    ] as const,
    currentLabel.family ?? "sans-serif",
  );
  const textSize = number("Size", currentLabel.size, 0.01);
  fields = labelFields;
  const styleRow = document.createElement("div");
  styleRow.className = "molvis-label-style molvis-figure-wide";
  fields.append(styleRow);
  function typeStyle(name: "Bold" | "Italic", checked: boolean) {
    const button = document.createElement(
      "fluent-toggle-button",
    ) as ToggleButton;
    button.setAttribute("icon-only", "");
    button.setAttribute("size", "small");
    button.pressed = checked;
    button.append(toolIcon(name === "Bold" ? "bold" : "italic"));
    styleRow.append(button, sketchCommandHint(button, name));
    return button;
  }
  const bold = typeStyle("Bold", !!currentLabel.bold);
  const italic = typeStyle("Italic", !!currentLabel.italic);
  styleRow.addEventListener("click", (event) => {
    const path = event.composedPath();
    if (path.includes(bold) || path.includes(italic)) save();
  });
  let ink = currentLabel.color ?? theme.labelFill;
  const textColor = sketchColorChoice("Text color", ink, (value) => {
    ink = value;
  });
  styleRow.append(textColor.element);
  const alignment =
    item.kind === "bracket"
      ? undefined
      : choice(
          "Alignment",
          [
            { id: "left", name: "Align left" },
            { id: "center", name: "Align center" },
            { id: "right", name: "Align right" },
          ] as const,
          currentLabel.align ?? "center",
        );
  alignment?.parentElement?.classList.add("molvis-figure-wide");
  for (const [key, input] of cornerFields) {
    input.addEventListener("focusin", () => {
      corner = key;
      currentLabel = {
        ...DEFAULT_BRACKET_LABEL,
        text: "",
        ...annotationLabel(item, key),
      };
      textSize.value = String(currentLabel.size);
      ink = currentLabel.color ?? theme.labelFill;
      textColor.update(ink);
      family.value = currentLabel.family ?? "sans-serif";
      bold.pressed = !!currentLabel.bold;
      italic.pressed = !!currentLabel.italic;
    });
  }
  fields = section("Geometry");
  const x = editPosition
    ? number("X position", item.x, undefined, "X")
    : undefined;
  const y = editPosition
    ? number("Y position", item.y, undefined, "Y")
    : undefined;
  const width = shape && number("Width", shape.width, 0.01, "W");
  const height = shape && number("Height", shape.height, 0.01, "H");
  const rotation =
    shape && number("Rotation", shape.rotation ?? 0, undefined, "°");
  if (rotation) fields.lastElementChild?.classList.add("molvis-figure-wide");
  if (shape) fields = section("Stroke");
  const stroke = shape && color("Color", shape.stroke ?? theme.bondStroke);
  const strokeWidth =
    shape && number("Width", shape.strokeWidth ?? DEFAULT_ANNOTATION_STROKE, 0);
  const fillToggle =
    filledShape && checkbox("Fill shape", filledShape.fill !== undefined);
  const fill =
    filledShape &&
    color("Fill color", filledShape.fill ?? DEFAULT_ANNOTATION_FILL);
  if (fillToggle && fill) {
    fill.disabled = !fillToggle.checked;
    fillToggle.addEventListener("change", () => {
      fill.disabled = !fillToggle.checked;
    });
  }
  const radius =
    item.kind === "rectangle" &&
    number("Corner radius", item.radius ?? DEFAULT_ANNOTATION_RADIUS, 0);

  host.append(form, error);
  if (textInput) activateSketchTextArea(textInput);
  form.onsubmit = (event) => event.preventDefault();
  form.addEventListener("change", save);
  function save() {
    if (!form.reportValidity()) return;
    const label: AnnotationLabel = {
      text: textInput?.value ?? currentLabel.text,
      size: Number(textSize.value),
      color:
        ink === (currentLabel.color ?? theme.labelFill)
          ? currentLabel.color
          : ink,
      family: family.value as AnnotationLabel["family"],
      align: alignment?.value as AnnotationLabel["align"],
      bold: bold.pressed,
      italic: italic.pressed,
    };
    const position = {
      x: x ? Number(x.value) : item.x,
      y: y ? Number(y.value) : item.y,
    };
    try {
      if (item.kind === "text") {
        commit({ ...item, ...position, label });
      } else if (width && height && rotation && stroke && strokeWidth) {
        const geometry = {
          ...position,
          width: Number(width.value),
          height: Number(height.value),
          rotation: Number(rotation.value),
          stroke:
            stroke.value === (shape?.stroke ?? theme.bondStroke)
              ? shape?.stroke
              : stroke.value,
          strokeWidth: Number(strokeWidth.value),
        };
        const fillColor = fillToggle?.checked ? fill?.value : undefined;
        if (item.kind === "bracket") {
          let updated: SketchAnnotation = {
            ...item,
            ...geometry,
          };
          for (const key of ANNOTATION_CORNERS) {
            const text = cornerFields.get(key)?.value ?? "";
            updated = withAnnotationLabel(
              updated,
              {
                ...(annotationLabel(item, key) ?? DEFAULT_BRACKET_LABEL),
                ...(key === corner ? label : {}),
                text,
              },
              key,
            );
          }
          commit(updated);
        } else if (item.kind === "rectangle" && radius) {
          commit({
            ...item,
            ...geometry,
            label: label.text.trim() ? label : undefined,
            fill: fillColor,
            radius: Number(radius.value),
          });
        } else if (item.kind === "ellipse") {
          commit({
            ...item,
            ...geometry,
            fill: fillColor,
            label: label.text.trim() ? label : undefined,
          });
        }
      }
      error.replaceChildren();
    } catch (failure) {
      error.replaceChildren(
        createNativeErrorBar({
          sentence: "Could not update the figure.",
          detail: failure instanceof Error ? failure.message : String(failure),
        }),
      );
    }
  }
}
