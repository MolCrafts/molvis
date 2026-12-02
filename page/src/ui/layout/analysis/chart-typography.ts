import {
  BarChart,
  type ChartTheme,
  LineChart,
  ScatterChart,
} from "@molcrafts/molplot";

// MolPlot's publication preset sets a serif family even when its host declares a
// font. Supply the workbench face to the spec builder so Vega measures and
// paints ticks, titles and legends with the same metrics.
function chartTheme(theme: ChartTheme, host: HTMLElement): ChartTheme {
  return {
    ...theme,
    font: { ...theme.font, family: getComputedStyle(host).fontFamily },
  };
}

type PlotSize = { width: number; height: number };

export class WorkbenchLineChart extends LineChart {
  protected override buildSpec(theme: ChartTheme, size: PlotSize) {
    return super.buildSpec(chartTheme(theme, this.container), size);
  }
}

export class WorkbenchBarChart extends BarChart {
  protected override buildSpec(theme: ChartTheme, size: PlotSize) {
    return super.buildSpec(chartTheme(theme, this.container), size);
  }
}

export class WorkbenchScatterChart extends ScatterChart {
  protected override buildSpec(theme: ChartTheme, size: PlotSize) {
    return super.buildSpec(chartTheme(theme, this.container), size);
  }
}
