import {
  Field,
  Input,
  MessageBar,
  MessageBarBody,
  makeStyles,
  mergeClasses,
  Select,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import type { SeriesPoint } from "@molcrafts/molplot";
import {
  estimateBoundingBoxVolume,
  estimateBoundingSphereVolume,
  estimateNBins,
  estimateRMax,
  type FrameRange,
  type Molvis,
  type PairRepresentation,
  PipelineTrajectory,
  RDF_ANALYSIS_ID,
  type RdfResult,
  type RdfTrajectoryResult,
  type ResolvedPairRepresentation,
  resolvePairRepresentation,
  runAnalysisOnWorker,
  snapshotFramesForAnalysis,
  warmComputeWorker,
} from "@molcrafts/molvis-stage";
import { ErrorBar } from "@molcrafts/ui/react-error";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanelEmpty } from "@/components/viewer/PanelEmpty";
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
  column: { display: "flex", flexDirection: "column", overflowX: "auto" },
  tableWidth: { minWidth: "430px" },
  row: {
    display: "flex",
    flexShrink: "0",
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
    backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground3} 30%, transparent)`,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground2,
  },
  content: {
    width: "32px",
    flexShrink: "0",
    paddingInline: tokens.spacingHorizontalXS,
    paddingBlock: tokens.spacingVerticalXS,
    textAlign: "right",
  },
  truncated: {
    minWidth: "0px",
    flex: "1",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    paddingInline: tokens.spacingHorizontalXS,
    paddingBlock: tokens.spacingVerticalXS,
  },
  scrollArea: { minHeight: "0px", flex: "1", overflowY: "auto" },
  row2: {
    display: "flex",
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontVariantNumeric: "tabular-nums",
    ":hover": {
      backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground3} 40%, transparent)`,
    },
  },
  row3: {
    display: "flex",
    width: "32px",
    flexShrink: "0",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingInline: tokens.spacingHorizontalXS,
    color: tokens.colorNeutralForeground2,
  },
  row4: {
    display: "flex",
    minWidth: "0px",
    flex: "1",
    alignItems: "center",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    paddingInline: tokens.spacingHorizontalXS,
  },
  groups: {
    display: "grid",
    gridTemplateColumns: "repeat(2,minmax(0,1fr))",
    gap: tokens.spacingHorizontalS,
  },
  column2: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalS,
    padding: tokens.spacingHorizontalS,
  },
  select: { width: "100%", minWidth: 0 },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    alignItems: "start",
    gap: tokens.spacingHorizontalSNudge,
  },
  input: {
    minWidth: "0px",
    fontVariantNumeric: "tabular-nums",
  },
  text2: {
    paddingInline: tokens.spacingHorizontalXXS,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorNeutralForeground2,
  },

  column3: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalSNudge,
  },
});

type VolumeSource = "manual" | "bbox" | "sphere";

/** Reference volume the panel computed for the user, and where it came from. */
interface DerivedVolume {
  value: number;
  source: string;
}

function PairChart({ result }: { result: RdfResult }) {
  const controller = useMemo<AnalysisChartController>(() => {
    const { r, y, nBins, yLabel } = result;
    const points: SeriesPoint[] = new Array(nBins);
    for (let i = 0; i < nBins; i++) points[i] = { x: r[i], y: y[i] };
    return {
      mount: (el) => {
        const chart = new WorkbenchLineChart(el, {
          series: [
            {
              id: "y",
              label: yLabel,
              initialPoints: points,
              mode: "lines",
            },
          ],
          xAxis: { label: "r (Å)", rangemode: "tozero", nticks: 6 },
          theme: "light",
          yAxis: { label: yLabel, rangemode: "tozero" },
          showLegend: false,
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
      chartKey={`${result.representation}-${result.nBins}-${result.rMax}`}
      title={result.yLabel}
    />
  );
}

// ---------------------------------------------------------------------------
// Raw Data Table
// ---------------------------------------------------------------------------

const TABLE_ROW_HEIGHT = 22;
const TABLE_OVERSCAN = 5;

export function pairCsv(result: RdfResult): string {
  const {
    r,
    y,
    gr,
    counts,
    density,
    nBins,
    yLabel,
    rUpper,
    coordinationNumber,
  } = result;
  const lines = [`r,${yLabel},g(r),counts,rho(r),r_upper,coordination_number`];
  for (let i = 0; i < nBins; i++) {
    lines.push(
      `${r[i]},${y[i]},${gr[i]},${counts[i]},${density[i]},${rUpper[i]},${coordinationNumber[i]}`,
    );
  }
  return lines.join("\n");
}

function downloadCsv(result: RdfResult) {
  const blob = new Blob([pairCsv(result)], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "pair-distribution.csv";
  a.click();
  URL.revokeObjectURL(url);
}

export function PairTable({ result }: { result: RdfResult }) {
  const styles = useStyles();

  const [scrollTop, setScrollTop] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  const { r, y, counts, nBins, yLabel, rUpper, coordinationNumber } = result;

  const totalHeight = nBins * TABLE_ROW_HEIGHT;
  const visibleCount = containerRef.current
    ? Math.ceil(containerRef.current.clientHeight / TABLE_ROW_HEIGHT)
    : 30;
  const startIdx = Math.max(
    0,
    Math.floor(scrollTop / TABLE_ROW_HEIGHT) - TABLE_OVERSCAN,
  );
  const endIdx = Math.min(nBins, startIdx + visibleCount + TABLE_OVERSCAN * 2);
  const offsetY = startIdx * TABLE_ROW_HEIGHT;

  const handleScroll = (e: React.UIEvent<HTMLDivElement>) => {
    setScrollTop(e.currentTarget.scrollTop);
  };

  const fmt = (v: number) => {
    if (Math.abs(v) < 1e-6) return "0";
    if (Math.abs(v) >= 100) return v.toFixed(2);
    if (Math.abs(v) >= 1) return v.toFixed(4);
    return v.toExponential(3);
  };

  return (
    <div
      className={styles.column}
      style={{ height: Math.min(nBins * TABLE_ROW_HEIGHT + 24, 300) }}
    >
      <div className={mergeClasses(styles.row, styles.tableWidth)}>
        <div className={styles.content}>#</div>
        <div className={styles.truncated} title="Bin center (Å)">
          r
        </div>
        <div className={styles.truncated}>{yLabel}</div>
        <div className={styles.truncated}>counts</div>
        <div className={styles.truncated} title="Upper bin edge (Å)">
          r upper
        </div>
        <div
          className={styles.truncated}
          title="Coordination number from r min to the upper bin edge (B neighbors per A atom)"
        >
          CN
        </div>
      </div>
      <div
        ref={containerRef}
        className={mergeClasses(styles.scrollArea, styles.tableWidth)}
        onScroll={handleScroll}
      >
        <div style={{ height: totalHeight, position: "relative" }}>
          <div
            style={{ position: "absolute", top: offsetY, left: 0, right: 0 }}
          >
            {Array.from({ length: endIdx - startIdx }, (_, offset) => {
              const i = startIdx + offset;
              return (
                <div
                  key={i}
                  className={styles.row2}
                  style={{ height: TABLE_ROW_HEIGHT }}
                >
                  <div className={styles.row3}>{i}</div>
                  <div className={styles.row4}>{fmt(r[i])}</div>
                  <div className={styles.row4}>{fmt(y[i])}</div>
                  <div className={styles.row4}>{counts[i]}</div>
                  <div className={styles.row4} title={String(rUpper[i])}>
                    {fmt(rUpper[i])}
                  </div>
                  <div
                    className={styles.row4}
                    title={String(coordinationNumber[i])}
                  >
                    {fmt(coordinationNumber[i])}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

function formatVolume(v: number): string {
  if (!Number.isFinite(v) || v <= 0) return "";
  return v >= 100 ? v.toFixed(2) : v.toFixed(4);
}

function formatAutoCaption(v: number | null | undefined): string | null {
  if (v === null || v === undefined || !Number.isFinite(v) || v <= 0) {
    return null;
  }
  const n = v >= 100 ? v.toFixed(1) : v.toFixed(2);
  return `≈ ${n}`;
}

function resolvedNeedsVolume(
  resolved: ResolvedPairRepresentation,
  hasBox: boolean,
): boolean {
  return resolved === "gr" && !hasBox;
}

export function RdfPanel({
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
  const [groupA, setGroupA] = useState(ALL_ATOMS_OPTION_ID);
  const [groupB, setGroupB] = useState(ALL_ATOMS_OPTION_ID);
  const [representation, setRepresentation] =
    useState<PairRepresentation>("auto");
  const [nBins, setNBins] = useState(""); // empty = Auto
  const [rMin, setRMin] = useState("0");
  const [rMax, setRMax] = useState(""); // empty = Auto
  const [volume, setVolume] = useState("");
  const [volumeSource, setVolumeSource] = useState<VolumeSource>("manual");
  const [hasBox, setHasBox] = useState(false);
  const [boxVolume, setBoxVolume] = useState<number | null>(null);
  const [autoRMax, setAutoRMax] = useState<number | null>(null);
  const [bboxVolume, setBboxVolume] = useState<number | null>(null);
  const [sphereVolume, setSphereVolume] = useState<number | null>(null);
  const [result, setResult] = useState<RdfTrajectoryResult | null>(null);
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

  const resolvedRep = useMemo((): ResolvedPairRepresentation => {
    if (representation === "auto") {
      return hasBox ? "gr" : "pair";
    }
    return representation;
  }, [representation, hasBox]);

  const needsManualVolume = resolvedNeedsVolume(resolvedRep, hasBox);

  const paramsKey = useMemo(
    () =>
      JSON.stringify({
        groupA,
        groupB,
        representation,
        nBins,
        rMin,
        rMax,
        volume,
        volumeSource,
        frameRange,
      }),
    [
      groupA,
      groupB,
      representation,
      nBins,
      rMin,
      rMax,
      volume,
      volumeSource,
      frameRange,
    ],
  );
  const stale =
    result !== null && resultKey !== null && resultKey !== paramsKey;

  useEffect(() => {
    if (!app) return;
    const update = () => {
      const { options: opts, selections } = collectAtomSelectionOptions(app);
      selectionsRef.current = selections;
      setModifiers(opts);
      if (opts.length === 0) {
        setGroupA(ALL_ATOMS_OPTION_ID);
        setGroupB(ALL_ATOMS_OPTION_ID);
        setResult(null);
        setResultKey(null);
      } else if (!groupA || !opts.some((o) => o.id === groupA)) {
        setGroupA(opts[0].id);
        setGroupB(opts[0].id);
      } else if (!groupB || !opts.some((o) => o.id === groupB)) {
        setGroupB(groupA);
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
  }, [app, groupA, groupB]);

  // Lazy-start the shared compute worker when this panel is shown, so the first
  // Run does not also pay worker boot + molrs WASM load.
  useEffect(() => {
    if (!app) return;
    void warmComputeWorker().catch(() => {
      /* first Run will surface the error */
    });
  }, [app]);

  useEffect(() => {
    if (!app) return;
    // `frame.box` is a frame-owned getter handle — do NOT free() it.
    let lastKey = "";
    const syncGeometry = () => {
      const frame = app.system.frame;
      if (!frame) {
        setHasBox(false);
        setBoxVolume(null);
        setAutoRMax(null);
        setBboxVolume(null);
        setSphereVolume(null);
        return;
      }
      const box = frame.box;
      const v = box ? box.volume() : null;
      const rEst = estimateRMax(frame);
      const bb = estimateBoundingBoxVolume(frame);
      const sp = estimateBoundingSphereVolume(frame);
      const key = `${v ?? "none"}|${rEst}|${bb ?? "n"}|${sp ?? "n"}`;
      if (key === lastKey) return;
      lastKey = key;
      if (v !== null && Number.isFinite(v) && v > 0) {
        setHasBox(true);
        setBoxVolume(v);
      } else {
        setHasBox(false);
        setBoxVolume(null);
      }
      setAutoRMax(rEst > 0 ? rEst : null);
      setBboxVolume(bb);
      setSphereVolume(sp);
    };
    syncGeometry();
    return app.events.on("frame-change", syncGeometry);
  }, [app]);

  // When volume source is bbox/sphere, mirror the estimate into the field.
  useEffect(() => {
    if (!needsManualVolume) return;
    if (volumeSource === "bbox" && bboxVolume != null) {
      setVolume(formatVolume(bboxVolume));
    } else if (volumeSource === "sphere" && sphereVolume != null) {
      setVolume(formatVolume(sphereVolume));
    }
  }, [needsManualVolume, volumeSource, bboxVolume, sphereVolume]);

  const handleGroupAChange = (val: string) => {
    setGroupA(val);
    if (!groupB || groupB === groupA) setGroupB(val);
  };

  const handleCompute = useCallback(() => {
    if (!app) return;
    const frame = app.system.frame;
    if (!frame) return;
    const selectionA = selectionsRef.current.get(groupA);
    const selectionB = selectionsRef.current.get(groupB);
    if (!selectionA) {
      setError("Group A selection not found.");
      return;
    }
    if (!selectionB) {
      setError("Group B selection not found.");
      return;
    }

    const resolved = resolvePairRepresentation(frame, representation);
    const needsVol = resolvedNeedsVolume(resolved, frame.box != null);

    let volumeParam: number | undefined;
    if (frame.box) {
      // Periodic: never send volume override unless user somehow forced one.
      // Box is the sole source for Auto g(r).
      volumeParam = undefined;
    } else if (needsVol) {
      const parsedVolume =
        volume.trim() === "" ? Number.NaN : Number.parseFloat(volume);
      if (!Number.isFinite(parsedVolume) || parsedVolume <= 0) {
        setError(
          "RDF g(r) needs a reference volume (Å³). Pick bounding box / sphere, or enter a value.",
        );
        return;
      }
      volumeParam = parsedVolume;
    }

    const parsedRMin = Number.parseFloat(rMin);
    const rMinParam =
      Number.isFinite(parsedRMin) && parsedRMin >= 0 ? parsedRMin : 0;

    let rMaxParam: number | undefined;
    if (rMax.trim() === "") {
      rMaxParam = undefined; // stage auto
    } else {
      const parsedRMax = Number.parseFloat(rMax);
      if (!(Number.isFinite(parsedRMax) && parsedRMax > rMinParam)) {
        setError("r_max must be > r_min.");
        return;
      }
      rMaxParam = parsedRMax;
    }

    let nBinsParam: number | undefined;
    if (nBins.trim() === "") {
      // Leave undefined so stage uses estimateNBins after resolving rMax —
      // but trajectory path needs a concrete value if rMax is also auto.
      // Resolve rMax client-side for auto bins consistency.
      const effectiveRMax = rMaxParam ?? estimateRMax(frame);
      if (!(effectiveRMax > rMinParam)) {
        setError("Could not estimate r_max — enter a value.");
        return;
      }
      nBinsParam = estimateNBins(effectiveRMax, rMinParam);
      if (rMaxParam === undefined) rMaxParam = effectiveRMax;
    } else {
      nBinsParam = Math.max(
        10,
        Math.min(500, Number.parseInt(nBins, 10) || 100),
      );
      if (rMaxParam === undefined) {
        const est = estimateRMax(frame);
        if (!(est > rMinParam)) {
          setError("Could not estimate r_max — enter a value.");
          return;
        }
        rMaxParam = est;
      }
    }

    // A live SelectionMask cannot cross postMessage — resolve groups against the
    // frame the form was just validated on.
    const groupASelection = wireAtomSelection(selectionA);
    const groupBSelection =
      groupA === groupB ? undefined : wireAtomSelection(selectionB);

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
          const noHistogram =
            trajectoryLength === 0
              ? "Load a trajectory first."
              : "No frames in the selected range produced a histogram (need ≥2 atoms per frame).";
          // The job materializes every selected frame up front; the buffers are
          // transferred to the worker rather than copied, and the frame range is
          // what bounds the cost.
          const frames = await snapshotFramesForAnalysis(
            trajectory,
            frameRange,
          );
          if (frames.length === 0) {
            setError(noHistogram);
            return;
          }

          const outcome = await runAnalysisOnWorker(
            {
              analysisId: RDF_ANALYSIS_ID,
              params: {
                nBins: nBinsParam,
                rMin: rMinParam,
                rMax: rMaxParam,
                volume: volumeParam,
                representation,
                groupASelection,
                groupBSelection,
              },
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
              text: "Pair distribution cancelled",
              type: "info",
            });
          } else if (outcome.payload === null) {
            setError(noHistogram);
          } else {
            setResult(outcome.payload as RdfTrajectoryResult);
            setResultKey(paramsKey);
          }
        } catch (e) {
          const message =
            e instanceof Error
              ? e.message
              : typeof e === "string"
                ? e
                : "Pair distribution computation failed";
          setError(message);
        } finally {
          setComputing(false);
        }
      })();
    });
  }, [
    app,
    groupA,
    groupB,
    representation,
    nBins,
    rMin,
    rMax,
    volume,
    frameRange,
    paramsKey,
    trajectoryLength,
  ]);

  /** Cooperative: the worker stops at its next frame checkpoint. */
  const handleCancel = useCallback(() => {
    cancelRef.current = true;
  }, []);

  const isSelf = groupA === groupB;
  const volumeBlank = volume.trim() === "";
  const volumeMissing = needsManualVolume && volumeBlank;
  const computeDisabled =
    computing ||
    !groupA ||
    volumeMissing ||
    trajectoryLength === 0 ||
    scopeBlocked;

  const autoBinsCaption = useMemo(() => {
    if (nBins.trim() !== "") return null;
    const r = rMax.trim() === "" ? autoRMax : Number.parseFloat(rMax);
    if (r === null || r === undefined || !Number.isFinite(r) || r <= 0) {
      return null;
    }
    const rMinV = Number.parseFloat(rMin);
    const rMinParam = Number.isFinite(rMinV) && rMinV >= 0 ? rMinV : 0;
    return String(estimateNBins(r, rMinParam));
  }, [nBins, rMax, rMin, autoRMax]);

  const autoRMaxCaption =
    rMax.trim() === "" ? formatAutoCaption(autoRMax) : null;

  /**
   * Volume behind a non-manual source. Derived values are meta lines, so the
   * estimate is read here and printed once under the source select — never fed
   * back into a readOnly input that looks editable.
   */
  const derivedVolume = useMemo((): DerivedVolume | null => {
    if (volumeSource === "bbox" && bboxVolume != null) {
      return { value: bboxVolume, source: "bounding box" };
    }
    if (volumeSource === "sphere" && sphereVolume != null) {
      return { value: sphereVolume, source: "bounding sphere" };
    }
    return null;
  }, [volumeSource, bboxVolume, sphereVolume]);

  return (
    <AnalysisPanelShell>
      <div className={styles.column2}>
        <div className={styles.groups}>
          <Field label="Group A">
            <Select
              appearance="underline"
              value={groupA}
              onChange={(_, { value }) => handleGroupAChange(value)}
              aria-label="Pair distribution group A"
              className={styles.select}
            >
              {modifiers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} ({m.count})
                </option>
              ))}
            </Select>
          </Field>

          <Field label="Group B">
            <Select
              appearance="underline"
              value={groupB}
              onChange={(_, { value }) => setGroupB(value)}
              aria-label="Pair distribution group B"
              className={styles.select}
            >
              {modifiers.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.label} ({m.count})
                </option>
              ))}
            </Select>
          </Field>
        </div>
        <Field label="Representation">
          <Select
            appearance="underline"
            value={representation}
            onChange={(_, { value: v }) =>
              setRepresentation(v as PairRepresentation)
            }
            aria-label="Pair distribution representation"
            className={styles.select}
          >
            <option value="auto">Auto ({hasBox ? "g(r)" : "p(r)"})</option>
            <option value="gr">RDF g(r)</option>
            <option value="pair">Pair distribution p(r)</option>
            <option value="density">Radial density ρ(r)</option>
          </Select>
        </Field>

        <div className={styles.grid}>
          <Field label="Bins">
            <Input
              appearance="underline"
              className={styles.input}
              value={nBins}
              onChange={(e) => setNBins(e.target.value)}
              placeholder={autoBinsCaption ?? "Auto"}
              aria-label="Number of bins (empty = Auto)"
            />
          </Field>
          <Field label="r min">
            <Input
              appearance="underline"
              className={styles.input}
              value={rMin}
              onChange={(e) => setRMin(e.target.value)}
              contentAfter="Å"
              placeholder="0"
              aria-label="r_min"
            />
          </Field>
          <Field label="r max">
            <Input
              appearance="underline"
              className={styles.input}
              value={rMax}
              onChange={(e) => setRMax(e.target.value)}
              contentAfter="Å"
              placeholder={autoRMaxCaption ?? "Auto"}
              aria-label="r_max (empty = Auto)"
            />
          </Field>
        </div>

        {/* Periodic g(r): density is derived — caption only, not a fake field. */}
        {hasBox && resolvedRep === "gr" && boxVolume != null && (
          <p className={styles.text2}>
            ρ from box · V = {formatVolume(boxVolume)} Å³
          </p>
        )}

        {needsManualVolume && (
          <div className={styles.column3}>
            <Field label={"Reference volume" + " (" + "Å³" + ")"}>
              <Select
                appearance="underline"
                value={volumeSource}
                onChange={(_, { value: v }) =>
                  setVolumeSource(v as VolumeSource)
                }
                aria-label="Reference volume source"
                className={styles.select}
              >
                {/* Item labels name the source; the value is the meta line. */}
                <option value="bbox">Bounding box</option>
                <option value="sphere">Bounding sphere</option>
                <option value="manual">Manual</option>
              </Select>
            </Field>
            {/* Only Manual is a real field; an estimate is derived — one muted
                line, never a readOnly input pretending to be editable. */}
            {volumeSource === "manual" ? (
              <Input
                appearance="underline"
                className={styles.input}
                value={volume}
                onChange={(e) => setVolume(e.target.value)}
                aria-label="Normalization volume in cubic angstrom"
              />
            ) : (
              derivedVolume && (
                <p className={styles.text2}>
                  V = {formatVolume(derivedVolume.value)} Å³ ·{" "}
                  {derivedVolume.source}
                </p>
              )
            )}
            {volumeMissing && (
              <MessageBar intent="warning">
                <MessageBarBody>
                  {volumeSource === "manual"
                    ? "Enter a positive volume (Å³) for g(r)"
                    : "No volume for this source — switch to Manual and enter one (Å³)"}
                </MessageBarBody>
              </MessageBar>
            )}
          </div>
        )}

        {error && (
          <ErrorBar
            sentence="Could not compute the pair distribution."
            detail={error}
          />
        )}
      </div>

      <AnalysisRunBar
        scope={children}
        onRun={handleCompute}
        onCancel={handleCancel}
        running={computing}
        progress={progress}
        disabled={computeDisabled}
        label={
          isSelf
            ? `Compute self-${resolvedRep === "gr" ? "RDF" : "histogram"}`
            : `Compute cross-${resolvedRep === "gr" ? "RDF" : "histogram"}`
        }
        summary={
          trajectoryLength === 0
            ? "Load a trajectory first"
            : trajectoryLength === 1
              ? "1 frame"
              : `${trajectoryLength} frames`
        }
        hint={
          scopeBlocked
            ? "Set an explicit end frame"
            : volumeMissing
              ? "Need reference volume"
              : undefined
        }
      />

      {!result && !computing && <PanelEmpty>No RDF yet</PanelEmpty>}

      {result && (
        <ResultSection
          stale={stale}
          onExport={() => downloadCsv(result.average)}
          chart={<PairChart result={result.average} />}
          data={<PairTable result={result.average} />}
        />
      )}
    </AnalysisPanelShell>
  );
}
