import type { SketchAnnotation } from "../annotations";
import type { SketchTool } from "../board/sketch_board";

type DrawingIcon = Exclude<SketchTool, "annotation"> | SketchAnnotation["kind"];

const icons = {
  bold: new URL(
    "@fluentui/svg-icons/icons/text_bold_20_regular.svg?inline",
    import.meta.url,
  ).href,
  italic: new URL(
    "@fluentui/svg-icons/icons/text_italic_20_regular.svg?inline",
    import.meta.url,
  ).href,
  theme: new URL(
    "@fluentui/svg-icons/icons/dark_theme_20_regular.svg?inline",
    import.meta.url,
  ).href,
  dismiss: new URL(
    "@fluentui/svg-icons/icons/dismiss_20_regular.svg?inline",
    import.meta.url,
  ).href,
  more: new URL(
    "@fluentui/svg-icons/icons/more_horizontal_20_regular.svg?inline",
    import.meta.url,
  ).href,
  save: new URL(
    "@fluentui/svg-icons/icons/save_20_regular.svg?inline",
    import.meta.url,
  ).href,
  export: new URL(
    "@fluentui/svg-icons/icons/arrow_export_20_regular.svg?inline",
    import.meta.url,
  ).href,
  properties: new URL(
    "@fluentui/svg-icons/icons/panel_right_20_regular.svg?inline",
    import.meta.url,
  ).href,
  duplicate: new URL(
    "@fluentui/svg-icons/icons/copy_20_regular.svg?inline",
    import.meta.url,
  ).href,
  rotate: new URL(
    "@fluentui/svg-icons/icons/arrow_rotate_clockwise_20_regular.svg?inline",
    import.meta.url,
  ).href,
  unlock: new URL(
    "@fluentui/svg-icons/icons/lock_open_20_regular.svg?inline",
    import.meta.url,
  ).href,
  undo: new URL(
    "@fluentui/svg-icons/icons/arrow_undo_20_regular.svg?inline",
    import.meta.url,
  ).href,
  redo: new URL(
    "@fluentui/svg-icons/icons/arrow_redo_20_regular.svg?inline",
    import.meta.url,
  ).href,
  clear: new URL(
    "@fluentui/svg-icons/icons/delete_20_regular.svg?inline",
    import.meta.url,
  ).href,
  fit: new URL(
    "@fluentui/svg-icons/icons/arrow_fit_20_regular.svg?inline",
    import.meta.url,
  ).href,
  zoomIn: new URL(
    "@fluentui/svg-icons/icons/zoom_in_20_regular.svg?inline",
    import.meta.url,
  ).href,
  zoomOut: new URL(
    "@fluentui/svg-icons/icons/zoom_out_20_regular.svg?inline",
    import.meta.url,
  ).href,
  files: new URL(
    "@fluentui/svg-icons/icons/folder_open_20_regular.svg?inline",
    import.meta.url,
  ).href,
  edit: new URL(
    "@fluentui/svg-icons/icons/more_horizontal_20_regular.svg?inline",
    import.meta.url,
  ).href,
  view: new URL(
    "@fluentui/svg-icons/icons/eye_20_regular.svg?inline",
    import.meta.url,
  ).href,
  molecule: new URL(
    "@fluentui/svg-icons/icons/beaker_20_regular.svg?inline",
    import.meta.url,
  ).href,
  figure: new URL(
    "@fluentui/svg-icons/icons/shapes_20_regular.svg?inline",
    import.meta.url,
  ).href,
  lock: new URL(
    "@fluentui/svg-icons/icons/lock_closed_20_regular.svg?inline",
    import.meta.url,
  ).href,
  pan: new URL(
    "@fluentui/svg-icons/icons/hand_left_20_regular.svg?inline",
    import.meta.url,
  ).href,
  rectangle: new URL(
    "@fluentui/svg-icons/icons/square_20_regular.svg?inline",
    import.meta.url,
  ).href,
  bracket: new URL(
    "@fluentui/svg-icons/icons/braces_20_regular.svg?inline",
    import.meta.url,
  ).href,
  ellipse: new URL(
    "@fluentui/svg-icons/icons/circle_20_regular.svg?inline",
    import.meta.url,
  ).href,
  text: new URL(
    "@fluentui/svg-icons/icons/textbox_20_regular.svg?inline",
    import.meta.url,
  ).href,
  select: new URL(
    "@fluentui/svg-icons/icons/cursor_20_regular.svg?inline",
    import.meta.url,
  ).href,
  erase: new URL(
    "@fluentui/svg-icons/icons/eraser_20_regular.svg?inline",
    import.meta.url,
  ).href,
  bond: new URL(
    "@fluentui/svg-icons/icons/line_20_regular.svg?inline",
    import.meta.url,
  ).href,
  atom: new URL(
    "@fluentui/svg-icons/icons/circle_20_regular.svg?inline",
    import.meta.url,
  ).href,
  ring: new URL(
    "@fluentui/svg-icons/icons/hexagon_20_regular.svg?inline",
    import.meta.url,
  ).href,
  fragment: new URL(
    "@fluentui/svg-icons/icons/puzzle_piece_20_regular.svg?inline",
    import.meta.url,
  ).href,
  chain: new URL(
    "@fluentui/svg-icons/icons/link_20_regular.svg?inline",
    import.meta.url,
  ).href,
  charge: new URL(
    "@fluentui/svg-icons/icons/add_circle_20_regular.svg?inline",
    import.meta.url,
  ).href,
  stereo: new URL(
    "@fluentui/svg-icons/icons/triangle_20_regular.svg?inline",
    import.meta.url,
  ).href,
} satisfies Record<DrawingIcon, string> & Record<string, string>;

export function toolIcon(tool: keyof typeof icons): HTMLElement {
  const icon = document.createElement("span");
  icon.className = "molvis-sketch-icon";
  icon.setAttribute("aria-hidden", "true");
  icon.style.maskImage = `url("${icons[tool]}")`;
  return icon;
}
