import {
  Button,
  Checkbox,
  Field,
  Input,
  Link,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Select,
  shorthands,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import { OpenRegular } from "@fluentui/react-icons";
import type { BarPoint } from "@molcrafts/molplot";
import {
  type ClusterResult,
  type ConnectivityMode,
  ensureClusterModifier,
  type Molvis,
  type SelectionMask,
  summarizeClusterMask,
} from "@molcrafts/molvis-stage";
import { ErrorBar } from "@molcrafts/ui/react-error";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { PanelEmpty } from "@/components/viewer/PanelEmpty";
import { MOLPY_CLUSTER_DOCS } from "@/lib/molpy-docs";
import { WorkbenchBarChart } from "@/ui/layout/analysis/chart-typography";

import { AnalysisChart } from "./analysis/AnalysisChart";
import { AnalysisPanelShell } from "./analysis/AnalysisPanelShell";
import { AnalysisRunBar } from "./analysis/AnalysisRunBar";

import { ResultSection } from "./analysis/ResultSection";

const useStyles = makeStyles({
  column: { display: "flex", flexDirection: "column" },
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
    width: "48px",
    flexShrink: "0",
    paddingInline: tokens.spacingHorizontalXS,
    paddingBlock: tokens.spacingVerticalXS,
    textAlign: "right",
  },
  button: {
    height: "auto",
    minWidth: "3.25rem",
    flex: "1",
    justifyContent: "flex-end",
    paddingInline: tokens.spacingHorizontalXS,
    paddingBlock: tokens.spacingVerticalXS,
    textAlign: "right",
    fontWeight: tokens.fontWeightRegular,
    ":hover": {
      backgroundColor: "transparent",
      color: tokens.colorNeutralForeground1,
    },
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
    width: "48px",
    flexShrink: "0",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingInline: tokens.spacingHorizontalXS,
    color: tokens.colorNeutralForeground2,
  },
  row4: {
    display: "flex",
    minWidth: "3.25rem",
    flex: "1",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingInline: tokens.spacingHorizontalXS,
  },
  column2: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalS,
    padding: tokens.spacingHorizontalS,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalXS,
    borderRadius: tokens.borderRadiusMedium,
    backgroundColor: `color-mix(in oklab, ${tokens.colorNeutralBackground3} 40%, transparent)`,
    padding: tokens.spacingHorizontalXS,
  },
  input: {
    minWidth: "0px",
    fontVariantNumeric: "tabular-nums",
  },
  content2: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
    paddingTop: tokens.spacingVerticalXS,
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

/**
 * Cutoff applied when the r_max field is left blank — the same default the
 * ClusterModifier starts from, restated here so a blank field never means
 * "keep whatever the last run used".
 */
const DEFAULT_R_MAX = 3.2;

interface ClusterPanelProps {
  app: Molvis | null;
}

interface ModifierOption {
  id: string;
  label: string;
  count: number;
}

function ClusterSizeChart({ result }: { result: ClusterResult }) {
  const controller = useMemo(() => {
    const { clusterSizes, numClusters } = result;
    const histogram = new Map<number, number>();
    for (let c = 0; c < numClusters; c++) {
      const size = clusterSizes[c];
      histogram.set(size, (histogram.get(size) ?? 0) + 1);
    }
    const points: BarPoint[] = Array.from(histogram.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([size, count]) => ({
        x: size,
        y: count,
        text: `${count} cluster${count === 1 ? "" : "s"} of size ${size}`,
      }));
    return {
      mount: (el: HTMLElement) => {
        if (points.length === 0) {
          return {
            ready: () => Promise.resolve(),
            dispose: () => undefined,
          };
        }
        const chart = new WorkbenchBarChart(el, {
          theme: "light",
          series: [{ id: "sizes", label: "clusters", points }],
          orientation: "v",
          xAxis: { label: "cluster size", dtype: "category" },
          yAxis: { label: "count", rangemode: "tozero" },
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
      chartKey={`${result.numClusters}-${result.nParticles}`}
      title="Cluster sizes"
    />
  );
}

const TABLE_ROW_HEIGHT = 22;
const TABLE_OVERSCAN = 5;

interface ClusterRow {
  id: number;
  size: number;
}

function downloadClusterCsv(result: ClusterResult) {
  const { clusterIdx, clusterSizes, numClusters, nParticles } = result;
  const lines = ["atom_id,cluster_id"];
  for (let i = 0; i < nParticles; i++) {
    lines.push(`${i},${clusterIdx[i]}`);
  }
  lines.push("");
  lines.push("cluster_id,size");
  for (let c = 0; c < numClusters; c++) {
    lines.push(`${c},${clusterSizes[c]}`);
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "clusters.csv";
  a.click();
  URL.revokeObjectURL(url);
}

function ClusterTable({
  rows,
  sortDir,
  onToggleSizeSort,
}: {
  rows: ClusterRow[];
  sortDir: "asc" | "desc" | null;
  onToggleSizeSort: () => void;
}) {
  const styles = useStyles();

  const [scrollTop, setScrollTop] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);

  const totalHeight = rows.length * TABLE_ROW_HEIGHT;
  const visibleCount = containerRef.current
    ? Math.ceil(containerRef.current.clientHeight / TABLE_ROW_HEIGHT)
    : 20;
  const startIdx = Math.max(
    0,
    Math.floor(scrollTop / TABLE_ROW_HEIGHT) - TABLE_OVERSCAN,
  );
  const endIdx = Math.min(
    rows.length,
    startIdx + visibleCount + TABLE_OVERSCAN * 2,
  );
  const offsetY = startIdx * TABLE_ROW_HEIGHT;

  const sizeHeader =
    sortDir === "asc" ? "Size ↑" : sortDir === "desc" ? "Size ↓" : "Size";

  return (
    <div
      className={styles.column}
      style={{ height: Math.min(rows.length * TABLE_ROW_HEIGHT + 24, 260) }}
    >
      <div className={styles.row}>
        <div className={styles.content}>Cluster</div>
        <Button
          className={styles.button}
          onClick={onToggleSizeSort}
          appearance="subtle"
          size="small"
        >
          {sizeHeader}
        </Button>
      </div>
      <div
        ref={containerRef}
        className={styles.scrollArea}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        <div style={{ height: totalHeight, position: "relative" }}>
          <div
            style={{ position: "absolute", top: offsetY, left: 0, right: 0 }}
          >
            {Array.from({ length: endIdx - startIdx }, (_, offset) => {
              const i = startIdx + offset;
              const row = rows[i];
              return (
                <div
                  key={row.id}
                  className={styles.row2}
                  style={{ height: TABLE_ROW_HEIGHT }}
                >
                  <div className={styles.row3}>{row.id}</div>
                  <div className={styles.row4}>{row.size}</div>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Connected-component clustering on the current frame (cutoff or bond
 * topology). No frame scope: the run writes a mask on HEAD via the pipeline.
 */
export const ClusterPanel: React.FC<ClusterPanelProps> = ({ app }) => {
  const styles = useStyles();

  const [mode, setMode] = useState<ConnectivityMode>("cutoff");
  const [rMax, setRMax] = useState(String(DEFAULT_R_MAX));
  const [useSelection, setUseSelection] = useState(false);
  const [selectionModId, setSelectionModId] = useState("");
  const [modifiers, setModifiers] = useState<ModifierOption[]>([]);
  const selectionsRef = useRef<Map<string, SelectionMask>>(new Map());
  const [result, setResult] = useState<ClusterResult | null>(null);
  const [computing, setComputing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [resultKey, setResultKey] = useState<string | null>(null);
  const [hasBonds, setHasBonds] = useState(false);
  const [sizeSort, setSizeSort] = useState<"asc" | "desc" | null>(null);

  /**
   * Cutoff this run will actually use: the typed value when it parses to a
   * positive length, else {@link DEFAULT_R_MAX}. A blank field resolves to a
   * stated default, never to whatever the modifier last held.
   */
  const effectiveRMax = useMemo(() => {
    const parsed = Number.parseFloat(rMax);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_R_MAX;
  }, [rMax]);
  /** The field does not spell out the cutoff that will run — name the default. */
  const rMaxDefaulted = Number.parseFloat(rMax) !== effectiveRMax;

  /**
   * What a *rerun* would change. Scene coloring is absent on purpose: the
   * ClusterModifier's own draw switch owns it, so this form neither sets it nor
   * goes stale over it.
   */
  const paramsKey = useMemo(
    () =>
      JSON.stringify({
        mode,
        rMax: effectiveRMax,
        useSelection,
        selectionModId,
      }),
    [mode, effectiveRMax, useSelection, selectionModId],
  );
  const stale =
    result !== null && resultKey !== null && resultKey !== paramsKey;

  useEffect(() => {
    if (!app) return;
    const checkBonds = () => {
      const frame = app.system.frame;
      if (!frame) {
        setHasBonds(false);
        return;
      }
      const bonds = frame.has("bonds") ? frame.get("bonds") : undefined;
      setHasBonds(bonds !== undefined && bonds !== null && bonds.nRows > 0);
    };
    checkBonds();
    return app.events.on("frame-change", checkBonds);
  }, [app]);

  useEffect(() => {
    if (!app) return;
    const update = () => {
      const selSet = app.selectionSet;
      selectionsRef.current = new Map(selSet);
      const pipelineMods = app.modifierPipeline.modifiers();
      const opts: ModifierOption[] = [];
      for (const mod of pipelineMods) {
        const mask = selSet.get(mod.id);
        if (mask) {
          opts.push({ id: mod.id, label: mod.name, count: mask.count() });
        }
      }
      setModifiers(opts);
      if (opts.length === 0) {
        setSelectionModId("");
      } else if (
        !selectionModId ||
        !opts.some((o) => o.id === selectionModId)
      ) {
        setSelectionModId(opts[0].id);
      }
    };
    const unsub1 = app.modifierPipeline.on("computed", update);
    const unsub2 = app.modifierPipeline.on("entry-added", update);
    const unsub3 = app.modifierPipeline.on("entry-removed", update);
    update();
    return () => {
      unsub1();
      unsub2();
      unsub3();
    };
  }, [app, selectionModId]);

  const handleCompute = useCallback(() => {
    if (!app) return;
    if (!app.system.frame) {
      setError("No frame loaded.");
      return;
    }

    setComputing(true);
    setError(null);

    void (async () => {
      try {
        const mod = ensureClusterModifier(app);
        mod.setMode(mode);
        if (mode === "cutoff") mod.setRMax(effectiveRMax);
        if (useSelection && selectionModId) {
          mod.selectionScopeId = selectionModId;
        } else {
          mod.selectionScopeId = null;
        }

        const frame = await app.applyPipeline({ fullRebuild: true });
        const atoms = frame?.has("atoms") ? frame.get("atoms") : undefined;
        const col = mod.columnName;
        const mask = atoms?.has(col) ? (atoms.view(col) as Int32Array) : null;
        if (!mask || !atoms) {
          setError(`Cluster modifier did not write ${col}.`);
          return;
        }
        const summary = summarizeClusterMask(mask);
        const r: ClusterResult = {
          clusterIdx: summary.clusterIdx,
          clusterSizes: summary.clusterSizes,
          numClusters: summary.numClusters,
          nParticles: atoms.nRows,
          mode,
          rMax: mode === "cutoff" ? mod.rMax : 0,
          minClusterSize: 1,
        };
        setResult(r);
        setResultKey(paramsKey);
        setSizeSort(null);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Cluster computation failed");
      } finally {
        setComputing(false);
      }
    })();
  }, [app, mode, effectiveRMax, useSelection, selectionModId, paramsKey]);

  const clusterRows: ClusterRow[] = useMemo(() => {
    if (!result) return [];
    const rows: ClusterRow[] = [];
    for (let c = 0; c < result.numClusters; c++) {
      rows.push({ id: c, size: result.clusterSizes[c] });
    }
    if (sizeSort === "asc") rows.sort((a, b) => a.size - b.size);
    else if (sizeSort === "desc") rows.sort((a, b) => b.size - a.size);
    return rows;
  }, [result, sizeSort]);

  const selectionBlocked = useSelection && modifiers.length === 0;

  return (
    <AnalysisPanelShell
      footer={
        <AnalysisRunBar
          onRun={handleCompute}
          running={computing}
          disabled={computing || selectionBlocked || !app}
          label="Compute clusters"
          summary={mode === "bonds" ? "Topology components" : "Distance cutoff"}
        />
      }
    >
      {/* Flat form — no collapsible section wrapper, like every other panel. */}
      <div className={styles.column2}>
        <Link target="_blank" rel="noreferrer" href={MOLPY_CLUSTER_DOCS}>
          Cluster · molpy handbook <OpenRegular aria-hidden />
        </Link>
        <Field label="Mode">
          <div className={styles.grid}>
            <ToggleButton
              checked={mode === "cutoff"}
              onClick={() => setMode("cutoff")}
              appearance="subtle"
              size="small"
            >
              Cutoff
            </ToggleButton>
            <ToggleButton
              checked={mode === "bonds"}
              onClick={() => setMode("bonds")}
              disabled={!hasBonds}
              title={
                hasBonds ? "Bond topology components" : "Frame has no bonds"
              }
              appearance="subtle"
              size="small"
            >
              Bonds
            </ToggleButton>
          </div>
        </Field>

        {mode === "cutoff" && (
          <Field
            hint={rMaxDefaulted ? `default ${DEFAULT_R_MAX}` : null}
            label={"r_max" + " (" + "Å" + ")"}
          >
            <Input
              appearance="underline"
              className={styles.input}
              value={rMax}
              onChange={(e) => setRMax(e.target.value)}
              placeholder={String(DEFAULT_R_MAX)}
              aria-label="Cutoff distance"
            />
          </Field>
        )}

        <div className={styles.content2}>
          <Checkbox
            checked={useSelection}
            onChange={(_, data) => setUseSelection(data.checked === true)}
            label="Limit to selected particles"
          />

          {useSelection && (
            <Field label="Selection">
              <Select
                appearance="underline"
                value={selectionModId}
                onChange={(_, { value }) => setSelectionModId(value)}
                aria-label="Cluster atom selection"
                className={styles.select}
              >
                {modifiers.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label} ({m.count})
                  </option>
                ))}
              </Select>
            </Field>
          )}
        </div>

        {selectionBlocked && (
          <MessageBar intent="warning">
            <MessageBarBody>
              Add a Select modifier (or selection mask) to limit clusters.
            </MessageBarBody>
          </MessageBar>
        )}
        {error && (
          <ErrorBar sentence="Could not compute clusters." detail={error} />
        )}
      </div>

      {!result && !error && !computing && (
        <PanelEmpty>No clusters yet</PanelEmpty>
      )}

      {result && result.numClusters > 0 && (
        <ResultSection
          stale={stale}
          onExport={() => downloadClusterCsv(result)}
          chart={<ClusterSizeChart result={result} />}
          data={
            <ClusterTable
              rows={clusterRows}
              sortDir={sizeSort}
              onToggleSizeSort={() =>
                setSizeSort((d) =>
                  d === null ? "desc" : d === "desc" ? "asc" : null,
                )
              }
            />
          }
        />
      )}

      {result && result.numClusters === 0 && (
        <PanelEmpty>No clusters found</PanelEmpty>
      )}
    </AnalysisPanelShell>
  );
};
