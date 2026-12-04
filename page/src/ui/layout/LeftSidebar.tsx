import {
  Button,
  makeStyles,
  shorthands,
  Tab,
  TabList,
  Text,
  Tooltip,
  tokens,
  useId,
} from "@fluentui/react-components";
import {
  ArrowClockwiseRegular,
  ArrowLeftRegular,
  BeakerRegular,
  DataTrendingRegular,
  DismissRegular,
  QuestionCircleRegular,
  SaveRegular,
} from "@fluentui/react-icons";
import {
  type AnalysisAtomSelection,
  CLUSTER_ANALYSIS_ID,
  getAnalysisDefinition,
  type Molvis,
  MSD_ANALYSIS_ID,
  type PipelineEntry,
  RDF_ANALYSIS_ID,
} from "@molcrafts/molvis-stage";
import { ErrorBar } from "@molcrafts/ui/react-error";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { PanelEmpty } from "@/components/viewer/PanelEmpty";
import { ViewerOperationState } from "@/components/viewer/ViewerOperationState";
import { useSelectedAtoms } from "@/hooks/useSelectedAtoms";
import { molpyDocsForAnalysis } from "@/lib/molpy-docs";

import { resolveModifierPanel } from "@/plugins";
import {
  getPluginAnalysisSpec,
  isPluginAnalysisId,
  pluginSpecToDefinition,
} from "@/plugins/analysis_catalog";
import { AnalysisPicker } from "./analysis/AnalysisPicker";
import {
  AnalysisScope,
  DEFAULT_SCOPE,
  formatScopeSummary,
  parseScopeRange,
  type ScopeState,
} from "./analysis/AnalysisScope";
import { GenericAnalysisPanel } from "./analysis/GenericAnalysisPanel";
import { MsdPanel } from "./analysis/MsdPanel";
import { PluginAnalysisPanel } from "./analysis/PluginAnalysisPanel";
import { RdfPanel } from "./analysis/RdfPanel";
import { RINGS_ANALYSIS_ID, RingsPanel } from "./analysis/RingsPanel";
import { useAnalysisCatalog } from "./analysis/useAnalysisCatalog";
import { useTrajectoryLength } from "./analysis/useAnalysisHooks";
import { ClusterPanel } from "./ClusterPanel";
import { useLeftShellOptional } from "./LeftShellContext";
import { PCATool } from "./PCATool";
import { StructureOptimizePanel } from "./StructureOptimizePanel";

const useStyles = makeStyles({
  row: {
    display: "flex",
    minHeight: "0px",
    flex: "1",
    alignItems: "flex-start",
    justifyContent: "center",
    padding: tokens.spacingHorizontalS,
  },
  column: {
    display: "flex",
    minHeight: "0px",
    flex: "1",
    flexDirection: "column",
  },
  content: {
    display: "flex",
    flexWrap: "wrap",
    alignContent: "flex-start",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  save: { width: "20px", height: "20px" },

  visuallyHidden: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  column2: {
    display: "flex",
    height: "100%",
    width: "100%",
    flexDirection: "column",
    backgroundColor: tokens.colorNeutralBackground1,
  },
  column3: {
    display: "flex",
    minHeight: "0px",
    flex: "1",
    flexDirection: "column",
    gap: 0,
  },
  row3: {
    zIndex: "20",
    display: "flex",
    height: "36px",
    width: "100%",
    minWidth: "0px",
    flexShrink: "0",
    justifyContent: "space-between",
    alignItems: "stretch",
    gap: tokens.spacingHorizontalXS,
    overflow: "hidden",
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
  },
  button: { flexShrink: "0" },
  label: {
    minWidth: "0px",
    flex: "1",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    paddingInline: tokens.spacingHorizontalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightRegular,
    alignSelf: "center",
  },
  scrollArea: { overflow: "auto", minHeight: "0px", flex: "1" },
  content2: { padding: tokens.spacingHorizontalS },
  text: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
    textAlign: "center",
    padding: tokens.spacingHorizontalM,
  },
  column4: {
    "&[hidden]": { display: "none" },
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalS,
    marginTop: 0,
    display: "flex",
    minHeight: "0px",
    flex: "1",
    flexDirection: "column",
  },
  pick: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  row4: {
    display: "grid",
    gap: tokens.spacingVerticalXS,
    padding: tokens.spacingHorizontalS,
  },
});

interface LeftSidebarProps {
  onClose: () => void;
  app: Molvis | null;
}

type AdvancedFeature = "compute" | "optimize";

const DEFAULT_ANALYSIS_ID = RDF_ANALYSIS_ID;

/** Product-only PCA panel id — no molrs catalog constant names it. */
const PCA_ANALYSIS_ID = "ml.pca";

/**
 * Analyses with a bespoke panel. Everything else in the catalog is driven by
 * `GenericAnalysisPanel` from its schema — there is no "not implemented" tier.
 */
const PANEL_ANALYSIS_IDS = new Set<string>([
  RDF_ANALYSIS_ID,
  MSD_ANALYSIS_ID,
  CLUSTER_ANALYSIS_ID,
  PCA_ANALYSIS_ID,
  RINGS_ANALYSIS_ID,
]);

/** Analyses that pick their own atom groups — hide the shared atom scope toggle. */
const OWNS_ATOM_SCOPE = new Set<string>([
  RDF_ANALYSIS_ID,
  MSD_ANALYSIS_ID,
  CLUSTER_ANALYSIS_ID,
  PCA_ANALYSIS_ID,
  RINGS_ANALYSIS_ID,
]);

/** Left-panel advanced tools — extend this list as new features land. */
const FEATURES: Array<{
  value: AdvancedFeature;
  label: string;
  icon: React.ReactElement;
}> = [
  { value: "compute", label: "Compute", icon: <DataTrendingRegular /> },
  { value: "optimize", label: "Optimization", icon: <BeakerRegular /> },
];

/** Prevent pointer events from leaking to the BabylonJS canvas. */
const stopPointerPropagation = (e: React.PointerEvent) => {
  e.stopPropagation();
};

export const LeftSidebar: React.FC<LeftSidebarProps> = ({ app, onClose }) => {
  const styles = useStyles();
  const id = useId();

  const leftShell = useLeftShellOptional();
  const [feature, setFeature] = useState<AdvancedFeature>("compute");
  const [optimizeVisited, setOptimizeVisited] = useState(false);
  const [analysisType, setAnalysisType] = useState<string>(DEFAULT_ANALYSIS_ID);
  const [scope, setScope] = useState<ScopeState>(DEFAULT_SCOPE);
  const [sceneDirty, setSceneDirty] = useState(
    () => app?.world.sceneIndex.hasUnsavedChanges ?? false,
  );
  // Bump when pipeline mutates so left config re-resolves the modifier.
  const [pipelineTick, setPipelineTick] = useState(0);
  const trajectoryLength = useTrajectoryLength(app);
  const indexComplete = app?.system.trajectory.indexComplete ?? true;
  const selectedAtoms = useSelectedAtoms(app);
  const catalog = useAnalysisCatalog(app, selectedAtoms.length > 0);
  const isPluginAnalysis = isPluginAnalysisId(analysisType);

  useEffect(() => {
    if (!app) return;
    const bump = () => setPipelineTick((t) => t + 1);
    const p = app.modifierPipeline;
    p.on("computed", bump);
    p.on("entry-added", bump);
    p.on("entry-removed", bump);
    return () => {
      p.off("computed", bump);
      p.off("entry-added", bump);
      p.off("entry-removed", bump);
    };
  }, [app]);

  // Sync local feature tabs when shell mode is driven from pipeline selection.
  useEffect(() => {
    if (!leftShell) return;
    if (leftShell.mode === "optimize") {
      setFeature("optimize");
      setOptimizeVisited(true);
    }
    if (leftShell.mode === "compute") setFeature("compute");
  }, [leftShell, leftShell?.mode]);

  const configModifier: PipelineEntry | null = useMemo(() => {
    // pipelineTick invalidates when modifiers mutate in place without id change.
    void pipelineTick;
    if (!app || !leftShell || leftShell.mode !== "modifier-config") return null;
    if (!leftShell.modifierId) return null;
    return (
      app.modifierPipeline
        .getEntries()
        .find((m) => m.id === leftShell.modifierId) ?? null
    );
  }, [app, leftShell, leftShell?.mode, leftShell?.modifierId, pipelineTick]);

  const handleLeftConfigUpdate = useCallback(() => {
    setPipelineTick((t) => t + 1);
  }, []);

  useEffect(() => {
    if (!app) {
      setSceneDirty(false);
      return;
    }
    setSceneDirty(app.world.sceneIndex.hasUnsavedChanges);
    return app.events.on("dirty-change", (isDirty) => {
      setSceneDirty(isDirty);
    });
  }, [app]);

  const selectedAnalysis = useMemo(() => {
    if (isPluginAnalysis) {
      const spec = getPluginAnalysisSpec(analysisType);
      return spec ? pluginSpecToDefinition(spec) : undefined;
    }
    // Product-only entries (Rings) live in the picker groups, not molrs catalog.
    const fromPicker = catalog.groups
      .flatMap((g) => g.entries)
      .find((e) => e.analysis.id === analysisType)?.analysis;
    if (fromPicker) return fromPicker;
    return getAnalysisDefinition(analysisType);
  }, [analysisType, isPluginAnalysis, catalog.groups]);
  const parsedScope = parseScopeRange(scope, trajectoryLength, {
    indexComplete,
  });
  const frameRange = parsedScope.ok
    ? parsedScope.range
    : { start: 0, endInclusive: 0, stride: 1 };
  const scopeBlocked = !parsedScope.ok;
  const hideAtomScope = OWNS_ATOM_SCOPE.has(analysisType);
  const scopeSummary = formatScopeSummary(
    scope,
    trajectoryLength,
    selectedAtoms.length,
  );

  const atomSelection: AnalysisAtomSelection =
    scope.atoms === "selection" && selectedAtoms.length > 0
      ? { kind: "indices", indices: selectedAtoms }
      : { kind: "all" };

  const hasData = catalog.hasData;

  // If the current pick becomes blocked after a data change, jump to the first
  // runnable analysis so the panel is never stuck on an unavailable entry.
  useEffect(() => {
    if (!hasData || catalog.probing || catalog.error) return;
    const entries = catalog.groups.flatMap((g) => g.entries);
    const current = entries.find((e) => e.analysis.id === analysisType);
    if (current && !current.blockedReason) return;
    const firstRunnable = entries.find((e) => !e.blockedReason);
    if (firstRunnable) setAnalysisType(firstRunnable.analysis.id);
  }, [hasData, catalog.probing, catalog.error, catalog.groups, analysisType]);

  const blockedReason = catalog.groups
    .flatMap((group) => group.entries)
    .find((entry) => entry.analysis.id === analysisType)?.blockedReason;

  // Frame scope only for multi-frame trajectories; single frames use defaults.
  const scopeNode =
    trajectoryLength > 1 ? (
      <AnalysisScope
        value={scope}
        onChange={setScope}
        trajectoryLength={trajectoryLength}
        indexComplete={indexComplete}
        selectedAtomCount={selectedAtoms.length}
        hideAtomScope={hideAtomScope}
      />
    ) : null;

  const selectFeature = (next: AdvancedFeature) => {
    setFeature(next);
    if (next === "compute") leftShell?.setComputeMode();
    else {
      setOptimizeVisited(true);
      leftShell?.setOptimizeMode();
    }
  };
  const analysisBody = catalog.error ? (
    <div className={styles.row}>
      <ErrorBar
        sentence="Could not check compute requirements."
        detail={catalog.error}
      />
    </div>
  ) : catalog.probing && !hasData ? (
    <div className={styles.row}>
      <ViewerOperationState
        phase="loading"
        message="Checking loaded data…"
        detail="Probing compute requirements against the current frame."
      />
    </div>
  ) : sceneDirty ? (
    <div
      role="status"
      aria-live="polite"
      aria-atomic="true"
      className={styles.column}
    >
      <div className={styles.content}>
        {<SaveRegular className={styles.save} />}
        <Text weight="semibold">Unsaved edits</Text>
        {app ? (
          <Button
            onClick={() => {
              app.commitScene();
            }}
            appearance="primary"
            size="small"
          >
            Save scene
          </Button>
        ) : undefined}
      </div>
    </div>
  ) : !hasData ? (
    <PanelEmpty>No structure</PanelEmpty>
  ) : (
    <div className={styles.column}>
      <span role="status" aria-live="polite" className={styles.visuallyHidden}>
        Compute requirements ready
      </span>
      {analysisType === RDF_ANALYSIS_ID && (
        <RdfPanel
          app={app}
          frameRange={frameRange}
          trajectoryLength={trajectoryLength}
          scopeBlocked={scopeBlocked}
        >
          {scopeNode}
        </RdfPanel>
      )}
      {analysisType === MSD_ANALYSIS_ID && (
        <MsdPanel
          app={app}
          frameRange={frameRange}
          trajectoryLength={trajectoryLength}
          scopeBlocked={scopeBlocked}
        >
          {scopeNode}
        </MsdPanel>
      )}
      {/* No scope: clustering runs on the current frame only. The scope control
          returns here when the panel consumes frameRange. */}
      {analysisType === CLUSTER_ANALYSIS_ID && <ClusterPanel app={app} />}
      {/* No scope: PCA spans every labelled frame by construction. It returns
          when the panel consumes frameRange. */}
      {analysisType === PCA_ANALYSIS_ID && <PCATool app={app} />}
      {/* No scope: SSSR runs on the current frame's bond graph. It returns when
          the panel consumes frameRange. */}
      {analysisType === RINGS_ANALYSIS_ID && <RingsPanel app={app} />}
      {/* No scope (control or summary): a plugin's run(ctx) receives only
          { app, params } — the shell cannot bound its frames. Both return when
          the plugin analysis contract carries a frameRange. */}
      {isPluginAnalysis && (
        <PluginAnalysisPanel app={app} analysisId={analysisType} />
      )}
      {selectedAnalysis &&
        !isPluginAnalysis &&
        !PANEL_ANALYSIS_IDS.has(analysisType) && (
          <GenericAnalysisPanel
            app={app}
            definition={selectedAnalysis}
            frameRange={frameRange}
            selection={atomSelection}
            blockedReason={blockedReason}
            scopeSummary={scopeSummary}
          >
            {scopeNode}
          </GenericAnalysisPanel>
        )}
    </div>
  );

  const ConfigPanel = configModifier
    ? resolveModifierPanel(configModifier)
    : null;
  const showModifierConfig =
    leftShell?.mode === "modifier-config" && configModifier !== null;

  return (
    <section
      aria-label="Advanced tools"
      className={styles.column2}
      onPointerDown={stopPointerPropagation}
    >
      <div className={styles.column3}>
        <div className={styles.row3}>
          {showModifierConfig ? (
            <>
              <Tooltip content="Back to compute" relationship="label">
                <Button
                  icon={<ArrowLeftRegular />}
                  onClick={() => leftShell?.closeLeftToCompute()}
                  className={styles.button}
                  appearance="subtle"
                  size="small"
                />
              </Tooltip>
              <span className={styles.label}>{configModifier.name}</span>
            </>
          ) : (
            <TabList
              aria-label="Advanced tool"
              selectedValue={feature}
              onTabSelect={(_, { value }) =>
                selectFeature(value as AdvancedFeature)
              }
            >
              {FEATURES.map((item) => (
                <Tooltip
                  key={item.value}
                  content={item.label}
                  relationship="label"
                >
                  <Tab
                    aria-label={item.label}
                    id={id + item.value}
                    aria-controls={`${id + item.value}-panel`}
                    value={item.value}
                    icon={item.icon}
                  />
                </Tooltip>
              ))}
            </TabList>
          )}
          {catalog.error && feature === "compute" && (
            <Tooltip
              relationship="label"
              content="Refresh compute requirements"
            >
              <Button
                size="small"
                appearance="subtle"
                icon={<ArrowClockwiseRegular />}
                onClick={catalog.retry}
              />
            </Tooltip>
          )}
          <Tooltip relationship="label" content="Close panel">
            <Button
              size="small"
              appearance="subtle"
              icon={<DismissRegular />}
              onClick={onClose}
            />
          </Tooltip>
        </div>
        {showModifierConfig && (
          <div className={styles.scrollArea}>
            <div className={styles.content2}>
              {ConfigPanel ? (
                <ConfigPanel
                  modifier={configModifier}
                  app={app}
                  onUpdate={handleLeftConfigUpdate}
                  surface="compute"
                />
              ) : (
                <p className={styles.text}>
                  No configuration panel for {configModifier.name}.
                </p>
              )}
            </div>
          </div>
        )}
        {/* Keep the panels mounted to preserve parameters and results across tab changes. */}
        <div
          id={`${id}compute-panel`}
          aria-labelledby={`${id}compute`}
          role="tabpanel"
          className={styles.column4}
          hidden={feature !== "compute" || showModifierConfig}
        >
          <div className={styles.row4}>
            <div>Analysis</div>
            <div className={styles.pick}>
              <AnalysisPicker
                groups={catalog.groups}
                selected={hasData ? selectedAnalysis : undefined}
                onSelect={setAnalysisType}
                showBlockedReasons={hasData}
                enabled={hasData && !catalog.probing && !catalog.error}
                probing={catalog.probing}
              />
              {selectedAnalysis && !isPluginAnalysis && (
                <Tooltip content="Analysis handbook" relationship="label">
                  <Button
                    as="a"
                    appearance="subtle"
                    size="small"
                    href={molpyDocsForAnalysis(analysisType)}
                    target="_blank"
                    rel="noreferrer"
                    icon={<QuestionCircleRegular />}
                  />
                </Tooltip>
              )}
            </div>
          </div>
          {analysisBody}
        </div>
        <div
          id={`${id}optimize-panel`}
          aria-labelledby={`${id}optimize`}
          role="tabpanel"
          className={styles.column4}
          hidden={feature !== "optimize" || showModifierConfig}
        >
          {optimizeVisited ? <StructureOptimizePanel app={app} /> : null}
        </div>
      </div>
    </section>
  );
};
