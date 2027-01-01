import {
  Button,
  makeStyles,
  shorthands,
  tokens,
} from "@fluentui/react-components";

import type { SeriesPoint } from "@molcrafts/molplot";
import { downloadBlob } from "@molcrafts/molvis-core/save-file";
import type { AnalysisResultKind } from "@molcrafts/molvis-stage";
import type React from "react";
import { useMemo } from "react";
import { reportStatus } from "@/lib/status-report";
import { WorkbenchLineChart } from "@/ui/layout/analysis/chart-typography";
import { AnalysisChart, type AnalysisChartController } from "./AnalysisChart";
import { isTypedArray, resultJsonBlob } from "./resultJson";

const useStyles = makeStyles({
  column: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalXS,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  text: {
    width: "32px",
    flexShrink: "0",
    textAlign: "right",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  surface: {
    height: "12px",
    flex: "1",
    overflow: "hidden",
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground3} 40%, transparent)`,
  },
  surface2: {
    height: "100%",
    borderRadius: tokens.borderRadiusSmall,
    backgroundColor: `color-mix(in oklab, ${tokens.colorBrandForeground1} 70%, transparent)`,
  },
  content: {
    width: "40px",
    flexShrink: "0",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontVariantNumeric: "tabular-nums",
  },
  text2: {
    paddingTop: tokens.spacingVerticalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalS,
  },
  surface3: {
    borderRadius: tokens.borderRadiusMedium,
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("1px"),
    backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground3} 15%, transparent)`,
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalS,
  },
  truncated: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  content2: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontVariantNumeric: "tabular-nums",
  },
  column2: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalS,
  },
  dl: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    columnGap: tokens.spacingHorizontalM,
    rowGap: tokens.spacingVerticalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  row2: {
    display: "flex",
    minWidth: "0px",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
  },
  dt: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorNeutralForeground2,
  },
  dd: {
    flexShrink: "0",
    fontFamily: tokens.fontFamilyMonospace,
    fontVariantNumeric: "tabular-nums",
  },
  button: {
    alignSelf: "flex-start",
    fontWeight: tokens.fontWeightRegular,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  text3: {
    paddingInline: tokens.spacingHorizontalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
});

/**
 * Render an analysis payload by its catalog `resultKind`.
 *
 * Payload field names differ per binding, so each renderer picks the first
 * field it recognises rather than hard-coding one analysis's shape.
 */

type Payload = Record<string, unknown>;

const isColumn = (value: unknown): value is ArrayLike<unknown> =>
  Array.isArray(value) || isTypedArray(value);

/** First present field among `keys`, as a number array. */
function pick(payload: Payload, keys: string[]): number[] {
  for (const key of keys) {
    const value = payload[key];
    if (Array.isArray(value) && value.every((n) => typeof n === "number"))
      return value;
    if (isTypedArray(value) && typeof value[0] === "number")
      return Array.from(value as ArrayLike<number>);
  }
  return [];
}

const X_KEYS = [
  "bin_centers",
  "binCenters",
  "k_values",
  "lagTimes",
  "lag_times",
  "times",
  "time",
  "frequencies",
  "frequency",
  "r",
  "centers",
  "x",
];
const Y_KEYS = [
  "rdf",
  "sk",
  "real",
  "msd",
  "vacf",
  "values",
  "intensities",
  "intensity",
  "gr",
  "density",
  "counts",
  "persistence",
  "correlation",
  "spectrum",
  "y",
];

function LineResult({ payload, label }: { payload: Payload; label: string }) {
  const controller = useMemo<AnalysisChartController | null>(() => {
    const x = pick(payload, X_KEYS);
    const y = pick(payload, Y_KEYS);
    if (x.length === 0 || y.length === 0) return null;
    const n = Math.min(x.length, y.length);
    const initialPoints: SeriesPoint[] = Array.from({ length: n }, (_, i) => ({
      x: x[i],
      y: y[i],
    }));
    return {
      mount: (el) => {
        const chart = new WorkbenchLineChart(el, {
          theme: "light",
          series: [{ id: "result", label, initialPoints, mode: "lines" }],
          xAxis: { rangemode: "tozero" },
          yAxis: { label, rangemode: "tozero" },
          showLegend: true,
        });
        return {
          ready: async () => {
            await chart.ready();
          },
          dispose: () => chart.dispose(),
        };
      },
    };
  }, [payload, label]);

  if (!controller) {
    return (
      <EmptyResult reason="the payload carries no plottable x/y columns" />
    );
  }
  return (
    <AnalysisChart controller={controller} chartKey={label} title={label} />
  );
}

function BarResult({ payload }: { payload: Payload }) {
  const styles = useStyles();

  const sizes = pick(payload, [
    "cluster_sizes",
    "clusterSizes",
    "sizes",
    "counts",
  ]);
  if (sizes.length === 0)
    return <EmptyResult reason="no bar data in the payload" />;
  const max = sizes.reduce((largest, size) => Math.max(largest, size), 0);
  const shown = sizes.slice(0, 40).map((size, cluster) => ({ size, cluster }));
  return (
    <div className={styles.column}>
      {shown.map(({ size, cluster }) => (
        <div key={cluster} className={styles.row}>
          <span className={styles.text}>{cluster}</span>
          <div className={styles.surface}>
            <div
              className={styles.surface2}
              style={{ width: `${max ? (size / max) * 100 : 0}%` }}
            />
          </div>
          <span className={styles.content}>{size}</span>
        </div>
      ))}
      {sizes.length > shown.length && (
        <p className={styles.text2}>
          showing {shown.length} of {sizes.length}
        </p>
      )}
    </div>
  );
}

function ScalarResult({ payload }: { payload: Payload }) {
  const styles = useStyles();

  const entries = Object.entries(payload).filter(
    ([, value]) => typeof value === "number",
  ) as [string, number][];
  if (entries.length === 0)
    return <EmptyResult reason="no scalar fields in the payload" />;
  return (
    <div className={styles.grid}>
      {entries.map(([key, value]) => (
        <div key={key} className={styles.surface3}>
          <div className={styles.truncated}>{key}</div>
          <div className={styles.content2}>
            {Number.isInteger(value) ? value : value.toPrecision(6)}
          </div>
        </div>
      ))}
    </div>
  );
}

function stats(values: number[]): { min: number; max: number; mean: number } {
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let sum = 0;
  for (const value of values) {
    if (value < min) min = value;
    if (value > max) max = value;
    sum += value;
  }
  return { min, max, mean: sum / values.length };
}

function MatrixResult({ payload }: { payload: Payload }) {
  const styles = useStyles();

  const shape = pick(payload, ["shape"]);
  const data = pick(payload, [
    "pmf",
    "density",
    "voxels",
    "diffraction",
    "bond_order",
    "features",
    "tensors",
    "data",
    "counts",
    "intensities",
  ]);
  if (data.length === 0)
    return <EmptyResult reason="no matrix data in the payload" />;
  const { min, max, mean } = stats(data);
  return (
    <div className={styles.column2}>
      <dl className={styles.dl}>
        <Stat
          label="shape"
          value={shape.length ? shape.join(" × ") : String(data.length)}
        />
        <Stat label="cells" value={String(data.length)} />
        <Stat label="min" value={min.toPrecision(4)} />
        <Stat label="max" value={max.toPrecision(4)} />
        <Stat label="mean" value={mean.toPrecision(4)} />
      </dl>
    </div>
  );
}

/** A non-array field as one table cell; nested records are left to the JSON. */
function cellText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "object") return null;
  return String(value);
}

function TableResult({ payload }: { payload: Payload }) {
  const styles = useStyles();

  const rows = Object.entries(payload)
    .map(([key, value]) => [key, cellText(value)] as const)
    .filter((entry): entry is readonly [string, string] => entry[1] !== null);
  const columns = Object.entries(payload).filter(
    (entry): entry is [string, ArrayLike<unknown>] => isColumn(entry[1]),
  );
  return (
    <div className={styles.column2}>
      {rows.length > 0 && (
        <dl className={styles.dl}>
          {rows.map(([key, value]) => (
            <Stat key={key} label={key} value={value} />
          ))}
        </dl>
      )}
      {columns.length > 0 && (
        <dl className={styles.dl}>
          {columns.map(([key, value]) => (
            <Stat key={key} label={key} value={`${value.length} values`} />
          ))}
        </dl>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  const styles = useStyles();

  return (
    <div className={styles.row2}>
      <dt className={styles.dt}>{label}</dt>
      <dd className={styles.dd}>{value}</dd>
    </div>
  );
}

function DownloadJson({ payload }: { payload: unknown }) {
  const styles = useStyles();

  const download = () => {
    try {
      downloadBlob(resultJsonBlob(payload), "compute.json");
    } catch (error) {
      reportStatus(
        "Could not download the Compute result.",
        "error",
        undefined,
        error instanceof Error ? error.message : String(error),
      );
    }
  };
  return (
    <Button
      onClick={download}
      className={styles.button}
      appearance="subtle"
      size="small"
    >
      Download JSON
    </Button>
  );
}

function EmptyResult({ reason }: { reason: string }) {
  const styles = useStyles();

  return <p className={styles.text3}>Nothing to show — {reason}.</p>;
}

interface ResultViewProps {
  resultKind: AnalysisResultKind;
  label: string;
  payload: unknown;
  /** All frame entries when the preview shows just one frame. */
  downloadPayload?: unknown;
}

export const ResultView: React.FC<ResultViewProps> = ({
  downloadPayload,
  ...preview
}) => {
  if (preview.payload === undefined || preview.payload === null) {
    return <EmptyResult reason="the run produced no payload" />;
  }
  return (
    <>
      <ResultPreview {...preview} />
      <DownloadJson payload={downloadPayload ?? preview.payload} />
    </>
  );
};

function ResultPreview({ payload, resultKind, label }: ResultViewProps) {
  if (isColumn(payload)) {
    return (
      <ScalarResult
        payload={{
          values: payload.length,
          first: payload[0],
        }}
      />
    );
  }
  const record = payload as Payload;

  switch (resultKind) {
    case "lineSeries":
    case "trajectorySeries":
      return <LineResult payload={record} label={label} />;
    case "barSeries":
      return <BarResult payload={record} />;
    case "scalar":
      return <ScalarResult payload={record} />;
    case "matrix":
    case "grid3":
      return <MatrixResult payload={record} />;
    case "table":
      return <TableResult payload={record} />;
    case "custom":
      return null;
  }
}
