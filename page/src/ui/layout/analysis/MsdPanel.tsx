import {
  Field,
  Link,
  makeStyles,
  Select,
  tokens,
} from "@fluentui/react-components";
import { OpenRegular } from "@fluentui/react-icons";
import type { SeriesPoint } from "@molcrafts/molplot";
import {
  type FrameRange,
  type Molvis,
  MSD_ANALYSIS_ID,
  type MsdTrajectoryResult,
  PipelineTrajectory,
  runAnalysisOnWorker,
  snapshotFramesForAnalysis,
  warmComputeWorker,
} from "@molcrafts/molvis-stage";
import { ErrorBar } from "@molcrafts/ui/react-error";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanelEmpty } from "@/components/viewer/PanelEmpty";
import { molpyDocsForAnalysis } from "@/lib/molpy-docs";
import { WorkbenchLineChart } from "@/ui/layout/analysis/chart-typography";

import { AnalysisChart, type AnalysisChartController } from "./AnalysisChart";
import { AnalysisPanelShell } from "./AnalysisPanelShell";
import { AnalysisRunBar } from "./AnalysisRunBar";

import { ResultSection } from "./ResultSection";
import {
  ALL_ATOMS_OPTION_ID,
  collectAtomSelectionOptions,
  type ModifierOption,
  type SelectionOptionMap,
  wireAtomSelection,
} from "./selectionOptions";

const useStyles = makeStyles({
  column: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalS,
    padding: tokens.spacingHorizontalS,
  },
  select: {
    height: "24px",
    width: "100%",
    minWidth: "0px",
    paddingInline: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
});

function MsdChart({ result }: { result: MsdTrajectoryResult }) {
  const controller = useMemo<AnalysisChartController>(() => {
    const points: SeriesPoint[] = result.result.frames.map((frame, i) => ({
      x: result.frameIndices[i],
      y: frame.mean,
    }));
    return {
      mount: (el) => {
        const chart = new WorkbenchLineChart(el, {
          theme: "light",
          series: [
            { id: "msd", label: "MSD", initialPoints: points, mode: "lines" },
          ],
          xAxis: { label: "Frame", rangemode: "tozero" },
          yAxis: { label: "MSD (Å²)", rangemode: "tozero" },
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
  }, [result]);

  return (
    <AnalysisChart
      controller={controller}
      chartKey={result.frameIndices.join(",")}
      title="MSD"
    />
  );
}

function downloadMsdCsv(result: MsdTrajectoryResult) {
  const lines = ["frame,msd"];
  for (let i = 0; i < result.result.frames.length; i++) {
    lines.push(`${result.frameIndices[i]},${result.result.frames[i].mean}`);
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "msd.csv";
  a.click();
  URL.revokeObjectURL(url);
}

export function MsdPanel({
  app,
  frameRange,
  trajectoryLength,
  scopeBlocked = false,
  children,
}: {
  app: Molvis | null;
  frameRange: FrameRange;
  trajectoryLength: number;
  scopeBlocked?: boolean;
  /** Shared frame-scope control; rendered in the pinned footer, above Run. */
  children?: React.ReactNode;
}) {
  const styles = useStyles();

  const [modifiers, setModifiers] = useState<ModifierOption[]>([]);
  const [selectionId, setSelectionId] = useState(ALL_ATOMS_OPTION_ID);
  const [result, setResult] = useState<MsdTrajectoryResult | null>(null);
  const [computing, setComputing] = useState(false);
  const [progress, setProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [resultKey, setResultKey] = useState<string | null>(null);
  const selectionsRef = useRef<SelectionOptionMap>(new Map());
  /** Polled by the worker host between frames; reset on every run. */
  const cancelRef = useRef(false);

  const paramsKey = useMemo(
    () => JSON.stringify({ selectionId, frameRange }),
    [selectionId, frameRange],
  );
  const stale =
    result !== null && resultKey !== null && resultKey !== paramsKey;

  useEffect(() => {
    if (!app) return;
    const update = () => {
      const { options, selections } = collectAtomSelectionOptions(app);
      selectionsRef.current = selections;
      setModifiers(options);
      if (!options.some((option) => option.id === selectionId)) {
        setSelectionId(options[0]?.id ?? ALL_ATOMS_OPTION_ID);
      }
    };
    const unsub1 = app.modifierPipeline.on("computed", update);
    const unsub2 = app.modifierPipeline.on("entry-added", update);
    const unsub3 = app.modifierPipeline.on("entry-removed", update);
    const unsub4 = app.primary.selection.on("selection-change", update);
    const unsub5 = app.events.on("frame-change", update);
    update();
    return () => {
      unsub1();
      unsub2();
      unsub3();
      unsub4();
      unsub5();
    };
  }, [app, selectionId]);

  // Lazy-start the shared compute worker when this panel is shown, so the first
  // Run does not also pay worker boot + molrs WASM load.
  useEffect(() => {
    if (!app) return;
    void warmComputeWorker().catch(() => {
      /* first Run will surface the error */
    });
  }, [app]);

  const handleCompute = useCallback(() => {
    if (!app) return;
    const selection = selectionsRef.current.get(selectionId);
    if (!selection) {
      setError("Atom selection not found.");
      return;
    }
    // A live SelectionMask cannot cross postMessage — resolve the group against
    // the current frame.
    const wireSelection = wireAtomSelection(selection);

    setComputing(true);
    setProgress(null);
    setError(null);
    cancelRef.current = false;
    requestAnimationFrame(() => {
      void (async () => {
        try {
          // What the pipeline computes, so the measurement sees the atoms
          // the canvas shows.
          const trajectory = new PipelineTrajectory(app.primary);
          // The job materializes every selected frame up front; the buffers are
          // transferred to the worker rather than copied, and the frame range is
          // what bounds the cost.
          const frames = await snapshotFramesForAnalysis(
            trajectory,
            frameRange,
          );
          if (frames.length < 2) {
            setError("MSD needs at least two valid frames.");
            return;
          }

          const outcome = await runAnalysisOnWorker(
            {
              analysisId: MSD_ANALYSIS_ID,
              params: { selection: wireSelection },
              frames,
            },
            {
              onProgress: (p) => {
                if (p.kind === "frame") {
                  setProgress({ completed: p.completed, total: p.total });
                }
              },
              shouldCancel: () => cancelRef.current,
            },
          );

          if (outcome.cancelled) {
            // Not a result: leave the chart and its stale key exactly as they
            // were, so a cancel never reads as a fresh update.
            app.events.emit("status-message", {
              text: "MSD cancelled",
              type: "info",
            });
          } else if (outcome.payload === null) {
            setError("MSD needs at least two valid frames.");
          } else {
            setResult(outcome.payload as MsdTrajectoryResult);
            setResultKey(paramsKey);
          }
        } catch (err) {
          setError(
            err instanceof Error ? err.message : "MSD computation failed",
          );
        } finally {
          setComputing(false);
        }
      })();
    });
  }, [app, selectionId, frameRange, paramsKey]);

  /** Cooperative: the worker stops at its next frame checkpoint. */
  const handleCancel = useCallback(() => {
    cancelRef.current = true;
  }, []);

  const computeDisabled = computing || trajectoryLength < 2 || scopeBlocked;

  return (
    <AnalysisPanelShell
      footer={
        <AnalysisRunBar
          scope={children}
          onRun={handleCompute}
          onCancel={handleCancel}
          running={computing}
          progress={progress}
          disabled={computeDisabled}
          label="Compute MSD"
          summary={
            scopeBlocked
              ? "Set an explicit end frame"
              : trajectoryLength < 2
                ? "Needs at least 2 frames"
                : `${trajectoryLength} frames`
          }
        />
      }
    >
      <div className={styles.column}>
        <Link
          target="_blank"
          rel="noreferrer"
          href={molpyDocsForAnalysis(MSD_ANALYSIS_ID)}
        >
          MSD · molpy handbook
          <OpenRegular aria-hidden />
        </Link>
        <Field label="Atoms">
          <Select
            appearance="underline"
            value={selectionId}
            onChange={(_, { value }) => setSelectionId(value)}
            aria-label="MSD atom selection"
            className={styles.select}
          >
            {modifiers.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label} ({m.count})
              </option>
            ))}
          </Select>
        </Field>

        {error && (
          <ErrorBar
            sentence="Could not compute mean squared displacement."
            detail={error}
          />
        )}
      </div>

      {!result && !computing && <PanelEmpty>No MSD yet</PanelEmpty>}

      {result && (
        <ResultSection
          stale={stale}
          onExport={() => downloadMsdCsv(result)}
          failures={result.failures.length}
        >
          <MsdChart result={result} />
        </ResultSection>
      )}
    </AnalysisPanelShell>
  );
}
