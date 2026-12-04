import type { themes } from "@molcrafts/molvis-core/theme";

const PORT_STROKE = "#c2410c";

export function canvasTheme(theme: typeof themes.light) {
  return {
    background: theme.colorNeutralBackground2,
    bondStroke: theme.colorNeutralForeground1,
    labelFill: theme.colorNeutralForeground1,
    selectionStroke: theme.colorBrandForeground1,
    portStroke: PORT_STROKE,
  };
}

export function defaultCanvasTheme() {
  // Fixed paints for headless depiction and exports, before a host supplies a theme.
  return {
    background: "#ffffff",
    bondStroke: "#1a1d23",
    labelFill: "#1a1d23",
    selectionStroke: "#007d7e",
    portStroke: PORT_STROKE,
  };
}
