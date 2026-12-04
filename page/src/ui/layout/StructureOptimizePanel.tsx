import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  DialogTrigger,
  Field,
  Link,
  MessageBar,
  MessageBarBody,
  makeStyles,
  Select,
  Switch,
  shorthands,
  Text,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import {
  BeakerRegular,
  DismissRegular,
  OpenRegular,
} from "@fluentui/react-icons";
import {
  assessFrameForOptimize,
  assessOptimizeSize,
  defaultOptimizer,
  runOptimize as executeOptimize,
  formatOptimizeError,
  type Molvis,
  OPTIMIZE_STALL_MS,
  type OptimizeOutcome,
  type OptimizerKind,
  optimizersForPotential,
  type PotentialKind,
  probeBrowserMemory,
  UnsavedSceneError,
  warmComputeWorker,
} from "@molcrafts/molvis-stage";
import { ErrorBar } from "@molcrafts/ui/react-error";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  sceneHasUnsavedEdits,
  UnsavedSceneDialog,
} from "@/components/unsaved-scene-dialog";
import { PanelEmpty } from "@/components/viewer/PanelEmpty";
import { useSelectedAtoms } from "@/hooks/useSelectedAtoms";
import { MOLPY_OPTIMIZE_DOCS } from "@/lib/molpy-docs";
import {
  OPTIMIZE_DIRTY_GATE_HINT,
  optimizeStagedLine,
} from "@/lib/optimize-staging-copy";
import { logStatusToConsole, reportStatus } from "@/lib/status-report";
import { NumericSetting } from "@/ui/layout/NumericSetting";

import { AnalysisPanelShell } from "./analysis/AnalysisPanelShell";
import { AnalysisRunBar } from "./analysis/AnalysisRunBar";

import { ResultSection } from "./analysis/ResultSection";

const useStyles = makeStyles({
  content: { minHeight: "0px", flex: "1", justifyContent: "center" },
  flaskConical: { width: "20px", height: "20px" },
  content2: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
  },
  messageBar: { marginTop: 0 },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalXS,
  },
  label: { fontWeight: tokens.fontWeightMedium },
  content3: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
    padding: tokens.spacingHorizontalS,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalS,
  },
  row: {
    display: "flex",
    minWidth: "0px",
    alignItems: "center",
    gap: tokens.spacingHorizontalXS,
  },
  truncated: {
    minWidth: "0px",
    flex: "1",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorNeutralForeground2,
  },
  button: {
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("0px"),
    backgroundColor: "transparent",
    boxShadow: "none",
    ":hover": { backgroundColor: tokens.colorNeutralBackground1Hover },
  },
  row2: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
  },
  text: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  grid2: {
    display: "grid",
    gridTemplateColumns: "1fr auto",
    columnGap: tokens.spacingHorizontalM,
    rowGap: tokens.spacingVerticalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontVariantNumeric: "tabular-nums",
  },
  text2: { color: tokens.colorNeutralForeground2 },
  content4: { textAlign: "right" },
  content5: { textAlign: "right", fontFamily: tokens.fontFamilyMonospace },
  text3: { textAlign: "right", color: tokens.colorStatusSuccessForeground1 },
  text4: { textAlign: "right", color: tokens.colorNeutralForeground2 },
  dialogSurface: {
    maxWidth: "28rem",
    gap: tokens.spacingHorizontalM,
    padding: tokens.spacingHorizontalL,
  },
  text5: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: "1.4",
    color: tokens.colorNeutralForeground2,
  },
  grid3: {
    display: "grid",
    width: "100%",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalSNudge,
  },
  button2: { width: "100%" },
});

interface StructureOptimizePanelProps {
  app: Molvis | null;
}

const POTENTIALS: Array<{ id: PotentialKind; label: string }> = [
  { id: "uff", label: "UFF" },
  { id: "mmff94", label: "MMFF94" },
  { id: "mmff94s", label: "MMFF94s" },
  { id: "soft", label: "Soft springs" },
];

const OPTIMIZERS: Array<{ id: OptimizerKind; label: string }> = [
  { id: "lbfgs", label: "L-BFGS" },
  { id: "damped", label: "Damped SD" },
];

type GuardKind = "size-warn" | "stall";

export const StructureOptimizePanel: React.FC<StructureOptimizePanelProps> = ({
  app,
}) => {
  const styles = useStyles();

  const selectedAtoms = useSelectedAtoms(app);
  const [potential, setPotential] = useState<PotentialKind>("uff");
  const [optimizer, setOptimizer] = useState<OptimizerKind>(() =>
    defaultOptimizer("uff"),
  );
  const [fixedIndices, setFixedIndices] = useState<number[]>([]);
  const [maxSteps, setMaxSteps] = useState(200);
  const [forceTol, setForceTol] = useState(0.05);
  // Default off: H-cap on proteins (e.g. 20k → 90k) exceeds WASM L-BFGS limits.
  const [addHydrogens, setAddHydrogens] = useState(false);
  const [running, setRunning] = useState(false);
  /** Live status line for the Run footer (not a fake percentage). */
  const [runLine, setRunLine] = useState<string | null>(null);
  const [progress, setProgress] = useState<{
    completed: number;
    total: number;
  } | null>(null);
  const [result, setResult] = useState<OptimizeOutcome | null>(null);
  /** Last run failure — shown in-panel (status bar truncates long MMFF lines). */
  const [runError, setRunError] = useState<string | null>(null);
  const [savePromptOpen, setSavePromptOpen] = useState(false);
  const [guard, setGuard] = useState<{
    kind: GuardKind;
    message: string;
  } | null>(null);
  const cancelRef = useRef(false);
  /** Last status/progress beat — stall watchdog resets on every beat. */
  const lastBeatRef = useRef(0);
  /** Suppress re-opening stall dialog until the next beat after Continue. */
  const stallArmedRef = useRef(true);

  const allowedOptimizers = useMemo(
    () => optimizersForPotential(potential),
    [potential],
  );

  const handlePotentialChange = useCallback((next: PotentialKind) => {
    setPotential(next);
    setOptimizer(defaultOptimizer(next));
    setRunError(null);
  }, []);

  const handleOptimizerChange = useCallback(
    (next: OptimizerKind) => {
      if (!optimizersForPotential(potential).includes(next)) return;
      setOptimizer(next);
      setRunError(null);
    },
    [potential],
  );

  const hasApp = app !== null;
  const selectionCount = selectedAtoms.length;
  const fixedCount = fixedIndices.length;

  const [frameSnapshot, setFrameSnapshot] = useState(() => ({
    frame: app?.system.frame,
  }));
  useEffect(() => {
    const refresh = () => setFrameSnapshot({ frame: app?.system.frame });
    refresh();
    if (!app) return;
    const off = [
      app.events.on("dirty-change", refresh),
      app.events.on("frame-change", refresh),
      app.events.on("frame-load-end", refresh),
    ];
    return () => {
      for (const unsubscribe of off) unsubscribe();
    };
  }, [app]);
  const { atomCount, bondCount, typeRisk } = useMemo(() => {
    const { frame } = frameSnapshot;
    return {
      atomCount: frame?.has("atoms") ? frame.get("atoms").nRows : 0,
      bondCount: frame?.has("bonds") ? frame.get("bonds").nRows : undefined,
      typeRisk: assessFrameForOptimize(frame ?? null, potential),
    };
  }, [frameSnapshot, potential]);

  // Memory budget from this browser session (deviceMemory / JS heap), not a
  // fixed atom ceiling — a 32 GiB machine can take larger jobs than 4 GiB.
  const sizeRisk = useMemo(
    () =>
      assessOptimizeSize(atomCount, potential, {
        ...probeBrowserMemory(),
        bondCount,
      }),
    [atomCount, bondCount, potential],
  );

  // Lazy-start the shared compute worker when this panel is shown — not at
  // app boot, and not as a fat per-feature bundle. Domain code + molrs WASM
  // still load on the first actual optimize job inside the worker.
  useEffect(() => {
    if (!app) return;
    void warmComputeWorker().catch(() => {
      /* first Run will surface the error */
    });
  }, [app]);

  const emitStatus = useCallback(
    (
      text: string,
      type: "info" | "error" | "success" | "warning" = "info",
      progressPct?: number,
    ) => {
      lastBeatRef.current = Date.now();
      if (app?.events?.emit) {
        app.events.emit("status-message", {
          text,
          type,
          progress: progressPct,
        });
      } else {
        reportStatus(text, type, progressPct);
      }
    },
    [app],
  );

  // Stall watchdog: no progress beat for OPTIMIZE_STALL_MS while running.
  useEffect(() => {
    if (!running) {
      stallArmedRef.current = true;
      return;
    }
    const id = window.setInterval(() => {
      if (!stallArmedRef.current) return;
      if (cancelRef.current) return;
      if (Date.now() - lastBeatRef.current < OPTIMIZE_STALL_MS) return;
      stallArmedRef.current = false;
      setGuard({
        kind: "stall",
        message: `No status update for ${Math.round(OPTIMIZE_STALL_MS / 1000)}s on ${atomCount.toLocaleString()} atoms. You can keep waiting, or cancel.`,
      });
    }, 1_500);
    return () => window.clearInterval(id);
  }, [running, atomCount]);

  const handleUseSelectionAsFixed = useCallback(() => {
    if (selectionCount === 0) return;
    setFixedIndices([...selectedAtoms]);
  }, [selectedAtoms, selectionCount]);

  const handleClearFixed = useCallback(() => {
    setFixedIndices([]);
  }, []);

  const runOptimize = useCallback(async () => {
    if (!app || running) return;
    cancelRef.current = false;
    stallArmedRef.current = true;
    lastBeatRef.current = Date.now();
    setRunning(true);
    setResult(null);
    setRunError(null);
    setRunLine("Starting optimization…");
    // Bar always on while running; fill updates when we have real step/%.
    setProgress({ completed: 0, total: 100 });
    setGuard(null);
    // Panel owns the live line (summary). Status bar only gets terminal lines
    // so we do not double-print "Starting optimization…" in two places.

    try {
      const outcome = await executeOptimize(app, {
        potential,
        optimizer,
        maxSteps,
        forceTol,
        fixedIndices,
        addHydrogens,
        shouldCancel: () => cancelRef.current,
        onProgress: ({ step, maxSteps: total }) => {
          lastBeatRef.current = Date.now();
          stallArmedRef.current = true;
          if (total > 0 && step >= 0) {
            const pct = Math.min(
              98,
              Math.round((step / Math.max(1, total)) * 100),
            );
            setProgress({ completed: Math.max(pct, 1), total: 100 });
            setRunLine(`Step ${step}/${total}`);
          }
        },
        onStatus: ({ message, progress: pct, step, maxSteps: ms }) => {
          lastBeatRef.current = Date.now();
          stallArmedRef.current = true;
          setRunLine(message);
          if (pct !== undefined && Number.isFinite(pct) && pct > 0) {
            setProgress({
              completed: Math.round(Math.max(0, Math.min(100, pct))),
              total: 100,
            });
          } else if (step !== undefined && ms !== undefined && ms > 0) {
            const mapped = Math.min(98, Math.round((step / ms) * 100));
            setProgress({ completed: Math.max(mapped, 1), total: 100 });
          }
        },
      });

      setResult(outcome);

      // The run leaves its coordinates staged in the workspace, so every
      // outcome — converged, capped or cancelled — ends on the save hint.
      emitStatus(
        optimizeStagedLine(outcome),
        !outcome.cancelled && outcome.converged ? "success" : "info",
      );
    } catch (err) {
      if (err instanceof UnsavedSceneError) {
        setSavePromptOpen(true);
        // "Unsaved" also covers a staged optimize result now, so the gate has
        // to name whose edits it is asking the user to deal with.
        emitStatus(OPTIMIZE_DIRTY_GATE_HINT, "info");
      } else {
        const message = formatOptimizeError(err);
        setRunError(message);
        logStatusToConsole(message, "error", undefined, err);
      }
    } finally {
      setRunning(false);
      setProgress(null);
      setRunLine(null);
      setGuard(null);
    }
  }, [
    addHydrogens,
    app,
    emitStatus,
    fixedIndices,
    forceTol,
    maxSteps,
    optimizer,
    potential,
    running,
  ]);

  /** Run click: type gate → size gate → unsaved gate → go. Errors stay in-panel. */
  const handleRun = useCallback(() => {
    if (!app || running) return;

    // Re-check against live frame (typeRisk memo may lag a tick after load).
    let liveType = typeRisk;
    try {
      liveType = assessFrameForOptimize(app.system.frame, potential);
    } catch {
      /* keep memoized */
    }
    if (liveType.level === "block") {
      setRunError(liveType.message);
      return;
    }

    if (sizeRisk.level === "hard_block" || sizeRisk.level === "soft_block") {
      setRunError(sizeRisk.message);
      return;
    }

    if (sizeRisk.level === "warn") {
      setRunError(null);
      setGuard({ kind: "size-warn", message: sizeRisk.message });
      return;
    }

    if (sceneHasUnsavedEdits(app)) {
      setSavePromptOpen(true);
      return;
    }
    setRunError(null);
    void runOptimize();
  }, [app, potential, runOptimize, running, sizeRisk, typeRisk]);

  const handleGuardContinue = useCallback(() => {
    if (!guard) return;
    if (guard.kind === "stall") {
      // Keep waiting — re-arm watchdog from now.
      lastBeatRef.current = Date.now();
      stallArmedRef.current = true;
      setGuard(null);
      emitStatus("Still optimizing… (keep waiting)", "warning");
      return;
    }
    // size-warn: proceed after user confirms.
    setGuard(null);
    if (!app) return;
    if (sceneHasUnsavedEdits(app)) {
      setSavePromptOpen(true);
      return;
    }
    void runOptimize();
  }, [app, emitStatus, guard, runOptimize]);

  const handleGuardCancel = useCallback(() => {
    if (guard?.kind === "stall") {
      cancelRef.current = true;
      setGuard(null);
      emitStatus("Cancelling optimization…", "warning");
      return;
    }
    setGuard(null);
    emitStatus("Optimization cancelled", "info");
  }, [emitStatus, guard]);

  const handleSaveAndRun = useCallback(() => {
    if (!app) return;
    setSavePromptOpen(false);
    app.commitScene();
    emitStatus("Scene saved", "success");
    void runOptimize();
  }, [app, emitStatus, runOptimize]);

  const handlePromptCancel = useCallback(() => {
    setSavePromptOpen(false);
    emitStatus("Optimization cancelled", "info");
  }, [emitStatus]);

  const handleCancel = useCallback(() => {
    cancelRef.current = true;
    emitStatus("Cancelling optimization…", "warning");
  }, [emitStatus]);

  if (!hasApp) {
    return (
      <div className={styles.content}>
        {<BeakerRegular className={styles.flaskConical} />}
        <Text weight="semibold">Viewer not ready</Text>
      </div>
    );
  }

  const potentialLabel =
    POTENTIALS.find((m) => m.id === potential)?.label ?? potential;
  // Running: live step line (not a mysterious bare "5%"). Idle: atom count.
  const summary = running
    ? (runLine ?? "Running…")
    : atomCount > 0
      ? `${atomCount.toLocaleString()} atoms${fixedCount > 0 ? ` · ${fixedCount} fixed` : ""}`
      : fixedCount > 0
        ? `${fixedCount} fixed`
        : undefined;

  const runBlocked =
    sizeRisk.level === "hard_block" ||
    sizeRisk.level === "soft_block" ||
    typeRisk.level === "block";

  /** Alerts sit in the footer, above Run — pre-run reading surface. */
  const showTypeBlock = !running && typeRisk.level === "block";
  const showTypeWarn = !running && typeRisk.level === "warn";
  const showRunError = !running && runError !== null && !showTypeBlock;
  const showSizeRisk = !running && sizeRisk.level !== "ok" && !showTypeBlock;
  const preRunAlerts =
    showTypeBlock || showTypeWarn || showRunError || showSizeRisk ? (
      <div className={styles.content2}>
        {showTypeBlock && (
          <ErrorBar
            sentence={`Cannot run ${potentialLabel}.`}
            explanation={typeRisk.issues.join(" ")}
          />
        )}
        {showTypeWarn && (
          <MessageBar intent="warning" className={styles.messageBar}>
            <MessageBarBody>
              <span className={styles.column}>
                {typeRisk.issues.map((issue: string) => (
                  <span key={issue}>{issue}</span>
                ))}
              </span>
            </MessageBarBody>
          </MessageBar>
        )}
        {showRunError && (
          <ErrorBar
            sentence="Could not optimize the structure."
            detail={runError}
          />
        )}
        {showSizeRisk &&
          (sizeRisk.level !== "warn" ? (
            <ErrorBar
              sentence="Cannot optimize this structure."
              explanation={sizeRisk.message}
            />
          ) : (
            <MessageBar intent="warning" className={styles.messageBar}>
              <MessageBarBody>{sizeRisk.message}</MessageBarBody>
            </MessageBar>
          ))}
      </div>
    ) : null;

  return (
    <>
      <AnalysisPanelShell
        footer={
          <AnalysisRunBar
            onRun={handleRun}
            onCancel={handleCancel}
            running={running}
            progress={progress}
            disabled={runBlocked}
            label="Run optimization"
            summary={summary}
            hint={preRunAlerts}
          />
        }
      >
        <div className={styles.content3}>
          <Link target="_blank" rel="noreferrer" href={MOLPY_OPTIMIZE_DOCS}>
            Geometry optimization · molpy handbook
            <OpenRegular aria-hidden />
          </Link>

          <div className={styles.grid}>
            <Field label="Potential">
              <Select
                appearance="underline"
                value={potential}
                disabled={running}
                onChange={(_, { value: v }) =>
                  handlePotentialChange(v as PotentialKind)
                }
                aria-label="Potential"
              >
                {POTENTIALS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </Select>
            </Field>

            <Field label="Optimizer">
              <Select
                appearance="underline"
                value={optimizer}
                disabled={running}
                onChange={(_, { value: v }) =>
                  handleOptimizerChange(v as OptimizerKind)
                }
                aria-label="Optimizer"
              >
                {OPTIMIZERS.map((m) => {
                  const allowed = allowedOptimizers.includes(m.id);
                  return (
                    <option
                      key={m.id}
                      value={m.id}
                      disabled={!allowed}
                      title={
                        allowed
                          ? undefined
                          : `${m.label} unavailable for this potential`
                      }
                    >
                      {m.label}
                    </option>
                  );
                })}
              </Select>
            </Field>
          </div>

          {/* Fixed atoms come from the canvas selection — a derived meta line
              plus its actions, not a field the user types into. */}
          <div className={styles.row}>
            <span className={styles.truncated}>
              {fixedCount === 0 ? "No fixed atoms" : `${fixedCount} fixed`}
            </span>
            <Button
              disabled={running || selectionCount === 0}
              onClick={handleUseSelectionAsFixed}
              className={styles.button}
              title={
                selectionCount === 0
                  ? "Select atoms on the canvas first"
                  : `Fix ${selectionCount} selected atom${selectionCount === 1 ? "" : "s"}`
              }
              appearance="secondary"
              size="small"
            >
              Use selection
            </Button>
            {fixedCount > 0 && (
              <Button
                disabled={running}
                onClick={handleClearFixed}
                className={styles.button}
                appearance="secondary"
                size="small"
              >
                Clear
              </Button>
            )}
          </div>

          <div className={styles.grid}>
            <NumericSetting
              label="Max steps"
              value={maxSteps}
              min={10}
              max={5000}
              step={10}
              onCommit={setMaxSteps}
              disabled={running}
            />
            <NumericSetting
              label="Force tolerance"
              value={forceTol}
              min={0.0001}
              max={1}
              step={0.001}
              onCommit={setForceTol}
              disabled={running}
            />
          </div>

          <div className={styles.row2}>
            <span className={styles.text}>Add hydrogens</span>
            <Switch
              aria-label="Add hydrogens"
              checked={addHydrogens}
              disabled={running}
              onChange={(_, { checked }) => setAddHydrogens(checked)}
            />
          </div>

          {!result && !running && <PanelEmpty>No optimization yet</PanelEmpty>}

          {result && (
            <ResultSection>
              <div className={styles.grid2}>
                <span className={styles.text2}>Potential</span>
                <span className={styles.content4}>
                  {POTENTIALS.find((m) => m.id === result.potential)?.label}
                </span>
                <span className={styles.text2}>Optimizer</span>
                <span className={styles.content4}>
                  {OPTIMIZERS.find((m) => m.id === result.optimizer)?.label ??
                    result.optimizer}
                </span>
                <span className={styles.text2}>Atoms</span>
                <span className={styles.content5}>{result.atomCount}</span>
                <span className={styles.text2}>Steps</span>
                <span className={styles.content5}>{result.steps}</span>
                <span className={styles.text2}>Energy</span>
                <span className={styles.content5}>
                  {result.energy.toFixed(3)}
                </span>
                <span className={styles.text2}>Max |F|</span>
                <span className={styles.content5}>
                  {result.maxForce.toFixed(4)}
                </span>
                <span className={styles.text2}>Status</span>
                {/* Success tone only when it converged; hitting the step cap is
                    a stop, not a success. */}
                <span
                  className={result.converged ? styles.text3 : styles.text4}
                >
                  {result.converged ? "Converged" : "Max steps"}
                </span>
              </div>
            </ResultSection>
          )}
        </div>
      </AnalysisPanelShell>

      <UnsavedSceneDialog
        open={savePromptOpen}
        title="Save before optimize?"
        description="Save canvas edits first, or cancel."
        saveLabel="Save and run"
        onSave={handleSaveAndRun}
        onCancel={handlePromptCancel}
      />

      <Dialog
        open={guard !== null}
        onOpenChange={(_, { open: next }) => {
          if (!next) handleGuardCancel();
        }}
      >
        <DialogSurface className={styles.dialogSurface}>
          <DialogBody>
            <DialogTitle
              action={
                <Tooltip content="Close dialog" relationship="label">
                  <DialogTrigger action="close" disableButtonEnhancement>
                    <Button appearance="subtle" icon={<DismissRegular />} />
                  </DialogTrigger>
                </Tooltip>
              }
            >
              {guard?.kind === "stall"
                ? "Optimization stalled"
                : "Large structure"}
            </DialogTitle>
            <DialogContent>
              <p className={styles.text5}>{guard?.message}</p>
            </DialogContent>
            <DialogActions>
              <div className={styles.grid3}>
                <Button
                  className={styles.button2}
                  onClick={handleGuardContinue}
                  appearance="primary"
                  size="small"
                >
                  {guard?.kind === "stall" ? "Keep waiting" : "Continue"}
                </Button>
                <Button
                  className={styles.button2}
                  onClick={handleGuardCancel}
                  appearance="secondary"
                  size="small"
                >
                  {guard?.kind === "stall" ? "Cancel run" : "Cancel"}
                </Button>
              </div>
            </DialogActions>
          </DialogBody>
        </DialogSurface>
      </Dialog>
    </>
  );
};
