import { type Theme, themes } from "@molcrafts/molvis-core/theme";
import { ELEMENT_COLORS } from "./element_colors";

const PORT_STROKE = "#c2410c";

export function canvasTheme(theme: Theme) {
  const tokens = themes[theme];
  return {
    background: tokens.colorNeutralBackground2,
    bondStroke: tokens.colorNeutralForeground1,
    labelFill: tokens.colorNeutralForeground1,
    elementColors: ELEMENT_COLORS[theme],
    selectionStroke: tokens.colorBrandForeground1,
    portStroke: PORT_STROKE,
  };
}

export function defaultCanvasTheme() {
  // Fixed paints for headless depiction and exports, before a host supplies a theme.
  return {
    background: "#ffffff",
    bondStroke: "#1a1d23",
    labelFill: "#1a1d23",
    elementColors: ELEMENT_COLORS.light,
    selectionStroke: "#007d7e",
    portStroke: PORT_STROKE,
  };
}
