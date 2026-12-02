import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  Caption1,
  Checkbox,
  Field,
  Input,
  makeStyles,
  mergeClasses,
  Select,
  shorthands,
  Text,
  tokens,
} from "@fluentui/react-components";
import {
  CHART_DEFAULT_COLOR,
  CHART_PALETTE,
  type ScatterMarkerConfig,
  type ScatterPoint,
} from "@molcrafts/molplot";
import {
  type DatasetExploration,
  type ExplorationColorBy,
  type ExplorationConfig,
  type Molvis,
  runExploration,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PanelEmpty } from "@/components/viewer/PanelEmpty";
import { ViewerOperationState } from "@/components/viewer/ViewerOperationState";
import { useViewerOperation } from "@/hooks/useViewerOperation";
import { WorkbenchScatterChart } from "@/ui/layout/analysis/chart-typography";

import {
  AnalysisChart,
  type AnalysisChartController,
} from "./analysis/AnalysisChart";
import { AnalysisPanelShell } from "./analysis/AnalysisPanelShell";
import { AnalysisRunBar } from "./analysis/AnalysisRunBar";

import { ResultSection } from "./analysis/ResultSection";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
  },
  fieldset2: { pointerEvents: "none", opacity: "0.6" },
  content: {
    overflow: "hidden",
    borderRadius: tokens.borderRadiusMedium,
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("1px"),
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
  },
  scrollArea: { maxHeight: "13.75rem", overflowY: "auto" },
  table: {
    width: "100%",
    tableLayout: "fixed",
    borderCollapse: "collapse",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  col: { width: "2.5rem" },
  col2: { width: "56px" },
  thead: {
    position: "sticky",
    top: "0px",
    zIndex: "10",
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground3,
  },
  th: { padding: tokens.spacingHorizontalXS, verticalAlign: "middle" },
  row: { display: "flex", alignItems: "center", justifyContent: "center" },
  columnHeading: {
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalXS,

    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightSemibold,
    letterSpacing: "0.03em",
    color: tokens.colorNeutralForeground2,
  },
  numeric: { textAlign: "right" },
  tr: {
    cursor: "pointer",
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
    "&:last-child": { borderBottomStyle: "solid", borderBottomWidth: "0px" },
    transitionTimingFunction: tokens.curveEasyEase,
    transitionDuration: tokens.durationFast,
  },
  tr2: {
    backgroundColor: `color-mix(in oklab, ${tokens.colorBrandForeground1} 5%, transparent)`,
    ":hover": {
      backgroundColor: `color-mix(in oklab, ${tokens.colorBrandForeground1} 10%, transparent)`,
    },
  },
  tr3: {
    ":hover": {
      backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground3} 40%, transparent)`,
    },
  },
  td: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalXS,
    fontFamily: tokens.fontFamilyMonospace,
  },
  td2: {
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalXS,
    textAlign: "right",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorNeutralForeground2,
  },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalS,
  },
  select: {
    height: "24px",
    width: "100%",
    minWidth: "0px",
    paddingInline: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },

  input: {
    minWidth: "0px",
    fontVariantNumeric: "tabular-nums",
  },
  analysisChart: { height: "224px", minHeight: "14rem" },
});

interface PCAToolProps {
  app: Molvis | null;
}

const DEFAULT_K = 3;
const K_MIN = 2;
const K_MAX = 20;
const DEFAULT_SEED = 42;
const COMPUTE_COPY = {
  running: "Computing the PCA map…",
  success: "PCA map ready",
  error: "PCA computation failed",
};
const SEEK_COPY = {
  running: "Loading the selected frame…",
  success: "Selected frame loaded",
  error: "Could not load the selected frame",
};

const CATEGORICAL_PALETTE = CHART_PALETTE;
const SOLID_COLOR = CHART_DEFAULT_COLOR;

type ClusteringMethod = "none" | "kmeans";

type ColorBy = ExplorationColorBy;

interface DescriptorInfo {
  /** Descriptor name (a key in `system.frameLabels`). */
  name: string;
  /** Number of frames where the label parses to a finite number. */
  finite: number;
  /** Total frame count. */
  total: number;
}

interface ColorByOption {
  value: string;
  label: string;
  disabled?: boolean;
  config: ColorBy;
}

function clamp(v: number, lo: number, hi: number): number {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v;
}

/**
 * Summarise each frame-label column into a descriptor row. The columns are
 * already materialised on `system.frameLabels`, so this is a pure derivation —
 * the UI never walks frame meta directly.
 */
function describeLabels(
  frameLabels: Map<string, Float64Array> | null,
): DescriptorInfo[] {
  if (!frameLabels) return [];
  const out: DescriptorInfo[] = [];
  for (const [name, column] of frameLabels) {
    let finite = 0;
    for (const v of column) if (Number.isFinite(v)) finite++;
    if (finite > 0) out.push({ name, finite, total: column.length });
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

function buildMarker(
  colorBy: ColorBy,
  exploration: DatasetExploration,
  frameLabels: Map<string, Float64Array> | null,
): ScatterMarkerConfig {
  const nFrames = exploration.descriptors.nFrames;

  if (colorBy.kind === "cluster") {
    const clusters = exploration.clusters;
    if (!clusters) return { color: SOLID_COLOR };
    const colors = new Array<string>(nFrames);
    for (let i = 0; i < nFrames; i++) {
      const cid = clusters[i];
      const safe = cid >= 0 ? cid % CATEGORICAL_PALETTE.length : 0;
      colors[i] = CATEGORICAL_PALETTE[safe];
    }
    return { color: colors };
  }

  if (colorBy.kind === "label") {
    const column = frameLabels?.get(colorBy.name);
    if (!column) return { color: SOLID_COLOR };
    return {
      color: Array.from(column),
      colorscale: "Viridis",
      showscale: true,
    };
  }

  if (colorBy.kind === "frame-index") {
    const arr = new Array<number>(nFrames);
    for (let i = 0; i < nFrames; i++) arr[i] = i;
    return { color: arr, colorscale: "Viridis", showscale: true };
  }

  return { color: SOLID_COLOR };
}

export function PCATool({ app }: PCAToolProps): React.ReactElement | null {
  const styles = useStyles();

  // Both slots mirror `System` state, kept in sync via the matching events.
  // `frameLabels` is rebuilt by the loader on every trajectory swap;
  // `exploration` is the persisted PCA result (cleared on swap).
  const [frameLabels, setFrameLabels] = useState<Map<
    string,
    Float64Array
  > | null>(() => app?.system.frameLabels ?? null);
  const [exploration, setExploration] = useState<DatasetExploration | null>(
    () => app?.system.exploration ?? null,
  );
  const [tickedDescriptors, setTickedDescriptors] = useState<Set<string>>(
    new Set(),
  );
  const [clusteringMethod, setClusteringMethod] =
    useState<ClusteringMethod>("none");
  const [kText, setKText] = useState<string>(String(DEFAULT_K));
  const [colorBy, setColorBy] = useState<ColorBy>({ kind: "frame-index" });
  const [resultKey, setResultKey] = useState<string | null>(null);
  const {
    feedback: computeFeedback,
    running: computing,
    run: runCompute,
    reset: resetCompute,
  } = useViewerOperation();
  const {
    feedback: seekFeedback,
    running: seeking,
    run: runSeek,
    reset: resetSeek,
  } = useViewerOperation();

  useEffect(() => {
    if (!app) return;
    setFrameLabels(app.system.frameLabels);
    setExploration(app.system.exploration);

    const offLabels = app.events.on("frame-labels-change", (labels) => {
      setFrameLabels(labels);
    });
    const offExploration = app.events.on("exploration-change", (next) => {
      setExploration(next);
    });

    return () => {
      offLabels();
      offExploration();
    };
  }, [app]);

  const descriptors = useMemo<DescriptorInfo[]>(
    () => describeLabels(frameLabels),
    [frameLabels],
  );

  const descriptorNames = useMemo(
    () => descriptors.map((d) => d.name),
    [descriptors],
  );

  const nFrames = useMemo(() => {
    if (!frameLabels) return 0;
    for (const column of frameLabels.values()) return column.length;
    return 0;
  }, [frameLabels]);

  // Auto-pick everything on new label sets.
  useEffect(() => {
    setTickedDescriptors(new Set(descriptorNames));
  }, [descriptorNames]);

  const parsedK = useMemo(() => {
    const n = Number.parseInt(kText, 10);
    if (!Number.isFinite(n)) return DEFAULT_K;
    return clamp(n, K_MIN, K_MAX);
  }, [kText]);

  /**
   * What a *rerun* would change. `colorBy` is deliberately absent: recoloring
   * is applied live by {@link buildMarker} against the existing projection, so
   * folding it in here marked a perfectly current map as stale.
   */
  const paramsKey = useMemo(
    () =>
      JSON.stringify({
        descriptors: [...tickedDescriptors].sort(),
        clusteringMethod,
        k: parsedK,
      }),
    [tickedDescriptors, clusteringMethod, parsedK],
  );
  const stale =
    exploration !== null && resultKey !== null && resultKey !== paramsKey;

  const computeDisabled =
    computing ||
    seeking ||
    descriptors.length === 0 ||
    tickedDescriptors.size < 2 ||
    nFrames < 3;

  const handleCompute = useCallback(() => {
    if (!app || !frameLabels || seeking) return;
    resetSeek();
    void runCompute(
      () => {
        const names = descriptorNames.filter((n) => tickedDescriptors.has(n));
        const config: ExplorationConfig = {
          descriptorNames: names,
          reduction: { method: "pca" },
          clustering:
            clusteringMethod === "kmeans"
              ? { method: "kmeans", k: parsedK, seed: DEFAULT_SEED }
              : { method: "none" },
          colorBy,
        };

        const result = runExploration(frameLabels, config);
        app.system.setExploration(result);
        setResultKey(paramsKey);

        if (colorBy.kind === "cluster" && !result.clusters) {
          setColorBy({ kind: "frame-index" });
        }
      },
      COMPUTE_COPY,
      { successDurationMs: 2400 },
    );
  }, [
    app,
    frameLabels,
    descriptorNames,
    tickedDescriptors,
    clusteringMethod,
    parsedK,
    colorBy,
    paramsKey,
    runCompute,
    resetSeek,
    seeking,
  ]);

  const toggleDescriptor = useCallback((name: string, checked: boolean) => {
    setTickedDescriptors((prev) => {
      const next = new Set(prev);
      if (checked) next.add(name);
      else next.delete(name);
      return next;
    });
  }, []);

  const selectAllState: boolean | "mixed" = useMemo(() => {
    if (descriptorNames.length === 0) return false;
    if (tickedDescriptors.size === 0) return false;
    if (tickedDescriptors.size === descriptorNames.length) return true;
    return "mixed";
  }, [descriptorNames.length, tickedDescriptors.size]);

  const toggleSelectAll = useCallback(() => {
    setTickedDescriptors((prev) => {
      if (prev.size === descriptorNames.length) return new Set();
      return new Set(descriptorNames);
    });
  }, [descriptorNames]);

  const colorByOptions: ColorByOption[] = useMemo(() => {
    const opts: ColorByOption[] = [];
    opts.push({
      value: "frame-index",
      label: "Frame index",
      config: { kind: "frame-index" },
    });
    opts.push({
      value: "cluster",
      label: "Cluster",
      disabled: clusteringMethod === "none",
      config: { kind: "cluster" },
    });
    for (const name of descriptorNames) {
      opts.push({
        value: `label:${name}`,
        label: `Descriptor: ${name}`,
        config: { kind: "label", name },
      });
    }
    opts.push({
      value: "solid",
      label: "Solid",
      config: { kind: "solid" },
    });
    return opts;
  }, [descriptorNames, clusteringMethod]);

  const currentColorByValue = useMemo(() => {
    if (colorBy.kind === "cluster") return "cluster";
    if (colorBy.kind === "frame-index") return "frame-index";
    if (colorBy.kind === "solid") return "solid";
    return `label:${colorBy.name}`;
  }, [colorBy]);

  const handleColorByChange = useCallback(
    (value: string) => {
      const opt = colorByOptions.find((o) => o.value === value);
      if (opt) setColorBy(opt.config);
    },
    [colorByOptions],
  );

  const axes = useMemo<[string, string]>(
    () => exploration?.embedding.axes ?? ["PC1", "PC2"],
    [exploration],
  );

  const scatterController = useMemo<AnalysisChartController | null>(() => {
    if (!exploration || !app) return null;
    const explorationSnap = exploration;
    const colorBySnap = colorBy;
    const axesSnap = axes;
    const frameLabelsSnap = frameLabels;
    return {
      mount: (el) => {
        const { coords } = explorationSnap.embedding;
        const pointCount = coords.length / 2;
        const points: ScatterPoint[] = new Array(pointCount);
        for (let i = 0; i < pointCount; i++) {
          points[i] = {
            x: coords[2 * i],
            y: coords[2 * i + 1],
            customdata: i,
          };
        }

        const chart = new WorkbenchScatterChart(el, {
          theme: "light",
          points,
          xAxis: { label: axesSnap[0] },
          yAxis: { label: axesSnap[1] },
          marker: {
            size: 6,
            ...buildMarker(colorBySnap, explorationSnap, frameLabelsSnap),
          },
          highlight: { index: app.system.trajectory.currentIndex ?? 0 },
          hovertemplate:
            "frame #%{customdata}<br>%{x:.3f}, %{y:.3f}<extra></extra>",
        });

        const offClick = chart.onPointClick((e) => {
          if (typeof e.customdata !== "number") return;
          resetCompute();
          void runSeek(() => app.seekFrame(e.customdata as number), SEEK_COPY, {
            successDurationMs: 1200,
          });
        });

        let rafId: number | null = null;
        let pending: number | null = null;
        const flush = () => {
          rafId = null;
          const i = pending;
          pending = null;
          if (i === null || i < 0 || i >= pointCount) return;
          chart.setHighlight(i);
        };
        const offFrame = app.events.on("frame-change", (i) => {
          pending = i;
          if (rafId === null) rafId = requestAnimationFrame(flush);
        });

        return {
          ready: async () => {
            await chart.ready();
          },
          dispose: () => {
            offClick();
            offFrame();
            if (rafId !== null) cancelAnimationFrame(rafId);
            chart.dispose();
          },
        };
      },
    };
  }, [app, exploration, colorBy, axes, frameLabels, resetCompute, runSeek]);

  const hasDescriptors = descriptors.length > 0;

  if (!hasDescriptors) {
    return (
      <AnalysisPanelShell
        footer={
          <AnalysisRunBar
            onRun={() => undefined}
            disabled
            label="Run PCA"
            summary="No frame labels available"
            hint="Load ExtXYZ with key=value comment properties."
          />
        }
      >
        <div>
          <Text weight="semibold">No frame labels</Text>
        </div>
      </AnalysisPanelShell>
    );
  }

  const runHint =
    nFrames < 3
      ? "Needs ≥ 3 frames with labels"
      : tickedDescriptors.size < 2
        ? "Pick ≥ 2 descriptors"
        : undefined;
  const operationFeedback = seekFeedback ?? computeFeedback;

  return (
    <AnalysisPanelShell
      footer={
        <AnalysisRunBar
          onRun={handleCompute}
          running={computing}
          disabled={computeDisabled}
          label={
            clusteringMethod === "kmeans"
              ? `Run PCA + k-means (k=${parsedK})`
              : "Run PCA"
          }
          summary={`${nFrames} frames · ${tickedDescriptors.size} descriptors`}
          hint={runHint}
        />
      }
    >
      <fieldset
        disabled={computing}
        aria-busy={computing}
        className={mergeClasses(styles.fieldset, computing && styles.fieldset2)}
      >
        <Accordion collapsible defaultOpenItems={["section"]}>
          <AccordionItem value="section">
            <AccordionHeader size="small">
              {"Descriptors"}{" "}
              <Caption1>{`${tickedDescriptors.size} / ${descriptors.length} selected`}</Caption1>
            </AccordionHeader>
            <AccordionPanel>
              <div className={styles.content}>
                <div className={styles.scrollArea}>
                  <table className={styles.table}>
                    <colgroup>
                      <col className={styles.col} />
                      <col />
                      <col className={styles.col2} />
                    </colgroup>
                    <thead className={styles.thead}>
                      <tr>
                        <th className={styles.th}>
                          <div className={styles.row}>
                            <Checkbox
                              checked={selectAllState}
                              aria-label="Toggle all descriptors"
                              onChange={toggleSelectAll}
                            />
                          </div>
                        </th>
                        <th className={styles.columnHeading}>Name</th>
                        <th
                          className={mergeClasses(
                            styles.columnHeading,
                            styles.numeric,
                          )}
                        >
                          Finite
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {descriptors.map((d) => {
                        const checked = tickedDescriptors.has(d.name);
                        return (
                          <tr
                            key={d.name}
                            className={mergeClasses(
                              styles.tr,
                              checked ? styles.tr2 : styles.tr3,
                            )}
                            onClick={() => toggleDescriptor(d.name, !checked)}
                          >
                            <td className={styles.th}>
                              <div className={styles.row}>
                                <Checkbox
                                  aria-label={`Include ${d.name} descriptor`}
                                  checked={checked}
                                  onClick={(event) => event.stopPropagation()}
                                  onChange={(_, { checked: next }) =>
                                    toggleDescriptor(d.name, next === true)
                                  }
                                />
                              </div>
                            </td>
                            <td
                              className={styles.td}
                              title={`${d.name} — ${d.finite}/${d.total} finite`}
                            >
                              {d.name}
                            </td>
                            <td className={styles.td2}>
                              {d.finite}/{d.total}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </AccordionPanel>
          </AccordionItem>
        </Accordion>

        <Accordion collapsible defaultOpenItems={["section"]}>
          <AccordionItem value="section">
            <AccordionHeader size="small">
              {"Clustering"}{" "}
              <Caption1>
                {clusteringMethod === "kmeans"
                  ? `k-means · k=${parsedK}`
                  : "Off — PCA only"}
              </Caption1>
            </AccordionHeader>
            <AccordionPanel>
              <div className={styles.column}>
                <Field label="Method">
                  <Select
                    appearance="underline"
                    value={clusteringMethod}
                    onChange={(_, { value: v }) =>
                      setClusteringMethod(v as ClusteringMethod)
                    }
                    className={styles.select}
                    aria-label="Clustering method"
                  >
                    <option value="none">Off (no clustering)</option>
                    <option value="kmeans">k-means</option>
                  </Select>
                </Field>

                {clusteringMethod === "kmeans" && (
                  <Field label={`k (${K_MIN}–${K_MAX})`}>
                    <Input
                      appearance="underline"
                      className={styles.input}
                      value={kText}
                      onChange={(e) => setKText(e.target.value)}
                      inputMode="numeric"
                      placeholder={String(DEFAULT_K)}
                      aria-label="Number of clusters"
                    />
                  </Field>
                )}
              </div>
            </AccordionPanel>
          </AccordionItem>
        </Accordion>

        <Accordion collapsible defaultOpenItems={["section"]}>
          <AccordionItem value="section">
            <AccordionHeader size="small">Color</AccordionHeader>
            <AccordionPanel>
              <Field label="Color by">
                <Select
                  appearance="underline"
                  value={currentColorByValue}
                  onChange={(_, { value }) => handleColorByChange(value)}
                  className={styles.select}
                  aria-label="Color by"
                >
                  {colorByOptions.map((opt) => (
                    <option
                      key={opt.value}
                      value={opt.value}
                      disabled={opt.disabled}
                    >
                      {opt.label}
                    </option>
                  ))}
                </Select>
              </Field>
            </AccordionPanel>
          </AccordionItem>
        </Accordion>
      </fieldset>

      {operationFeedback && <ViewerOperationState {...operationFeedback} />}

      {!exploration && !computing && !computeFeedback && !seekFeedback && (
        <PanelEmpty>No map yet</PanelEmpty>
      )}

      {exploration && scatterController && (
        <ResultSection stale={stale}>
          <div
            aria-busy={computing || seeking}
            aria-disabled={computing || seeking}
            inert={computing || seeking ? true : undefined}
            className={mergeClasses((computing || seeking) && styles.fieldset2)}
          >
            <AnalysisChart
              controller={scatterController}
              chartKey={`${resultKey ?? "pca"}-${axes[0]}-${axes[1]}-${colorBy.kind}`}
              title={`PCA · ${axes[0]} vs ${axes[1]}`}
              className={styles.analysisChart}
            />
          </div>
        </ResultSection>
      )}
    </AnalysisPanelShell>
  );
}
