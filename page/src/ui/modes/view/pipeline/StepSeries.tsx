import {
  Button,
  Caption1Strong,
  Dropdown,
  makeStyles,
  Option,
  Spinner,
  Text,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { ChartMultipleRegular, StopRegular } from "@fluentui/react-icons";
import type { SeriesPoint } from "@molcrafts/molplot";
import {
  evaluateSeries,
  type Molvis,
  PipelineCancelledError,
  PipelineEvents,
  type PipelineOutputs,
} from "@molcrafts/molvis-stage";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  AnalysisChart,
  type AnalysisChartController,
} from "@/ui/layout/analysis/AnalysisChart";
import { WorkbenchLineChart } from "@/ui/layout/analysis/chart-typography";
import { useTrajectoryLength } from "@/ui/layout/analysis/useAnalysisHooks";

const useStyles = makeStyles({
  section: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingVerticalS,
    paddingBlock: tokens.spacingVerticalS,
    borderTop: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  grow: { flexGrow: 1, minWidth: 0 },
  error: { color: tokens.colorPaletteRedForeground1 },
});

/** The numeric attributes `stepId` published, as `<step id>.<name>` keys. */
export function stepSeriesKeys(
  outputs: PipelineOutputs | null,
  stepId: string,
): string[] {
  if (!outputs) return [];
  const prefix = `${stepId}.`;
  return [...outputs.attributes]
    .filter(
      ([key, value]) => key.startsWith(prefix) && typeof value === "number",
    )
    .map(([key]) => key)
    .sort();
}

/** {@link stepSeriesKeys} of the presented run, kept current. */
function useStepSeriesKeys(app: Molvis, stepId: string): string[] {
  const pipeline = app.modifierPipeline;
  const [keys, setKeys] = useState(() =>
    stepSeriesKeys(pipeline.presentedOutputs, stepId),
  );
  useEffect(() => {
    const sync = () =>
      setKeys(stepSeriesKeys(pipeline.presentedOutputs, stepId));
    sync();
    pipeline.on(PipelineEvents.COMPUTED, sync);
    return () => {
      pipeline.off(PipelineEvents.COMPUTED, sync);
    };
  }, [pipeline, stepId]);
  return keys;
}

type SeriesRun =
  | { status: "idle" }
  | { status: "running" }
  | { status: "done"; key: string; points: SeriesPoint[] }
  | { status: "error"; message: string };

/**
 * A step's published numbers over the whole timeline: each frame is
 * evaluated through the pipeline without presenting it, and the chosen
 * attribute is plotted against the frame index. Shown only for a step that
 * publishes a number, on a trajectory.
 */
export function StepSeries({ app, stepId }: { app: Molvis; stepId: string }) {
  const styles = useStyles();
  const keys = useStepSeriesKeys(app, stepId);
  const frameCount = useTrajectoryLength(app);
  const [chosen, setChosen] = useState<string | null>(null);
  const [run, setRun] = useState<SeriesRun>({ status: "idle" });
  const abort = useRef<AbortController | null>(null);

  useEffect(() => () => abort.current?.abort(), []);

  const key = chosen !== null && keys.includes(chosen) ? chosen : keys[0];

  const plot = async () => {
    if (!key) return;
    abort.current?.abort();
    const controller = new AbortController();
    abort.current = controller;
    setRun({ status: "running" });
    const frames = Array.from({ length: frameCount }, (_, i) => i);
    try {
      const values = await evaluateSeries(
        app.primary,
        key,
        frames,
        controller.signal,
      );
      const points = frames.flatMap((x, i) => {
        const y = values[i];
        return y === null ? [] : [{ x, y }];
      });
      setRun({ status: "done", key, points });
    } catch (error) {
      if (error instanceof PipelineCancelledError) {
        setRun({ status: "idle" });
        return;
      }
      setRun({ status: "error", message: (error as Error).message });
    }
  };

  const controller = useMemo<AnalysisChartController | null>(() => {
    if (run.status !== "done") return null;
    return {
      mount: (el) => {
        const chart = new WorkbenchLineChart(el, {
          theme: "light",
          series: [
            {
              id: "series",
              label: run.key,
              initialPoints: run.points,
              mode: "lines",
            },
          ],
          xAxis: { label: "Frame" },
          yAxis: { label: run.key },
          showLegend: false,
        });
        return {
          ready: () => chart.ready(),
          dispose: () => chart.dispose(),
        };
      },
    };
  }, [run]);

  if (keys.length === 0 || frameCount < 2) return null;

  return (
    <section className={styles.section} aria-label="Over frames">
      <Caption1Strong as="h4">Over frames</Caption1Strong>
      <div className={styles.row}>
        <Dropdown
          className={styles.grow}
          appearance="underline"
          size="small"
          aria-label="Published value"
          value={key}
          selectedOptions={key ? [key] : []}
          onOptionSelect={(_, data) => setChosen(data.optionValue ?? null)}
        >
          {keys.map((k) => (
            <Option key={k} value={k}>
              {k}
            </Option>
          ))}
        </Dropdown>
        {run.status === "running" ? (
          <Tooltip content="Stop" relationship="label">
            <Button
              size="small"
              appearance="subtle"
              icon={<StopRegular />}
              onClick={() => abort.current?.abort()}
            />
          </Tooltip>
        ) : (
          <Button
            size="small"
            icon={<ChartMultipleRegular />}
            onClick={() => void plot()}
          >
            Plot
          </Button>
        )}
      </div>
      {run.status === "running" && (
        <Spinner size="tiny" label={`Evaluating ${frameCount} frames…`} />
      )}
      {run.status === "error" && (
        <Text className={styles.error}>{run.message}</Text>
      )}
      {controller && run.status === "done" && (
        <AnalysisChart
          controller={controller}
          chartKey={`${run.key}:${run.points.length}`}
          title={run.key}
        />
      )}
    </section>
  );
}
