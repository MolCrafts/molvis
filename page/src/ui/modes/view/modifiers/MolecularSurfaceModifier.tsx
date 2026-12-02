import {
  Field,
  Input,
  makeStyles,
  Select,
  Switch,
  tokens,
} from "@fluentui/react-components";
import {
  type MolecularSurfaceModifier as CoreMolecularSurfaceModifier,
  MAX_ALPHA_SHAPE_ATOMS,
  type Molvis,
  type RadiusSet,
  type SurfaceAlgorithm,
  type SurfaceDomain,
  type SurfaceReport,
} from "@molcrafts/molvis-stage";
import { ErrorBar } from "@molcrafts/ui/react-error";
import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import type { ModifierPanelSurface } from "@/plugins/types";
import { ScalarSliderRow } from "./ScalarSliderRow";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightRegular,
  },
  select: {
    height: "24px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
    paddingInline: tokens.spacingHorizontalXS,
  },
  label2: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input: {
    height: "24px",
    paddingInline: tokens.spacingHorizontalS,
  },
  text: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
    fontFamily: tokens.fontFamilyMonospace,
    fontVariantNumeric: "tabular-nums",
  },
  text2: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorStatusDangerForeground1,
  },
});

interface Props {
  modifier: CoreMolecularSurfaceModifier;
  app: Molvis | null;
  onUpdate: () => void;
  surface?: ModifierPanelSurface;
}

const PIPELINE_COPY = {
  running: "Rebuilding surface…",
  success: "Surface updated",
  error: "Could not rebuild surface",
};

/**
 * Flat list — no family headers. Order runs cheapest-and-tightest to
 * loosest, which is also roughly how often each one is wanted.
 */
const ALGORITHMS: ReadonlyArray<{ value: SurfaceAlgorithm; label: string }> = [
  { value: "vdw", label: "Union of balls (vdW)" },
  { value: "sas", label: "Solvent-accessible (SAS)" },
  { value: "ses", label: "Solvent-excluded (SES)" },
  { value: "gaussian", label: "Gaussian density" },
  { value: "hull", label: "Convex hull" },
  { value: "alpha", label: "Alpha shape" },
];

/**
 * One muted meta line: what the run actually built, never a locked input.
 * Field algorithms report their grid; mesh algorithms report their triangles.
 */
function describeRun(report: SurfaceReport): string | null {
  if (report.shape && report.spacing !== null) {
    const [nx, ny, nz] = report.shape;
    const voxels = nx * ny * nz;
    const count =
      voxels >= 1e6
        ? `${(voxels / 1e6).toFixed(1)}M`
        : `${Math.round(voxels / 1000)}k`;
    return `grid ${nx}×${ny}×${nz} · ${report.spacing.toFixed(2)} Å · ${count} voxels`;
  }
  if (report.triangleCount) {
    return `${report.triangleCount.toLocaleString()} triangles`;
  }
  return null;
}

export const MolecularSurfaceModifier: React.FC<Props> = ({
  modifier,
  app,
  onUpdate,
  surface = "full",
}) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    PIPELINE_COPY,
  );
  const algorithm = modifier.algorithm;
  const report = modifier.report;
  const showCompute = surface === "full" || surface === "compute";

  const isGaussian = algorithm === "gaussian";
  const isHull = algorithm === "hull";
  const isAlpha = algorithm === "alpha";
  const usesProbe = algorithm === "sas" || algorithm === "ses";
  // The hull is built from the spheres themselves; there is no grid to
  // resolve, so it has no resolution knob.
  const usesGrid = !isHull && !isAlpha;
  // Alpha shape works on atom centres — α is the scale knob, not radii.
  const usesRadii = !isGaussian && !isAlpha;
  // The periodic-cell domain and the radius table belong to the solvent
  // family (vdW / SAS / SES): a ball field per atom on a voxel grid.
  const usesCell = usesRadii && !isHull;
  const alpha = modifier.alphaParams;
  const solvent = modifier.solventParams;
  const gaussian = modifier.gaussianParams;
  const resolution = isGaussian ? gaussian.resolution : solvent.resolution;

  const commit = () => {
    void applyPipeline();
  };

  const setResolution = (value: number) => {
    if (isGaussian) modifier.setGaussianParams({ resolution: value });
    else modifier.setSolventParams({ resolution: value });
    onUpdate();
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      {showCompute && (
        <>
          <Field
            className={styles.content}
            label={{ children: "Algorithm", className: styles.label }}
          >
            <Select
              appearance="underline"
              value={algorithm}
              onChange={(_, { value: v }) => {
                modifier.setAlgorithm(v as SurfaceAlgorithm);
                commit();
              }}
              aria-label="Surface algorithm"
              className={styles.select}
            >
              {ALGORITHMS.map(({ value, label }) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </Select>
          </Field>

          {usesGrid && (
            <ScalarSliderRow
              label="Resolution"
              unit="Å"
              value={resolution}
              min={0.1}
              max={2}
              step={0.05}
              onPreview={setResolution}
              onCommit={commit}
            />
          )}

          {usesProbe && (
            <ScalarSliderRow
              label="Probe radius"
              unit="Å"
              value={solvent.probeRadius}
              min={0}
              max={5}
              step={0.05}
              onPreview={(probeRadius) => {
                modifier.setSolventParams({ probeRadius });
                onUpdate();
              }}
              onCommit={commit}
            />
          )}

          {usesRadii && (
            <ScalarSliderRow
              label="Radius scale"
              value={solvent.radiusScale}
              min={0.2}
              max={2}
              step={0.05}
              onPreview={(radiusScale) => {
                modifier.setSolventParams({ radiusScale });
                onUpdate();
              }}
              onCommit={commit}
            />
          )}

          {usesCell && (
            <>
              <Field
                className={styles.content}
                label={{ children: "Domain", className: styles.label }}
              >
                <Select
                  appearance="underline"
                  value={solvent.domain}
                  onChange={(_, { value: v }) => {
                    modifier.setSolventParams({ domain: v as SurfaceDomain });
                    commit();
                  }}
                  aria-label="Surface domain"
                  className={styles.select}
                >
                  <option value="atoms">Around the atoms</option>
                  <option value="cell">Periodic cell</option>
                </Select>
              </Field>
              <Field
                className={styles.content}
                label={{ children: "Radii", className: styles.label }}
              >
                <Select
                  appearance="underline"
                  value={solvent.radiusSet}
                  onChange={(_, { value: v }) => {
                    modifier.setSolventParams({ radiusSet: v as RadiusSet });
                    commit();
                  }}
                  aria-label="Radius table"
                  className={styles.select}
                >
                  <option value="tkatchenko">Spacefill</option>
                  <option value="bondi">Bondi</option>
                </Select>
              </Field>
              {solvent.domain === "cell" && (
                <Field
                  className={styles.row}
                  label={{
                    children: "Cap cut faces",
                    className: styles.label2,
                  }}
                >
                  <Switch
                    checked={solvent.caps}
                    onChange={(_, { checked: on }) => {
                      modifier.setSolventParams({ caps: on });
                      commit();
                    }}
                  />
                </Field>
              )}
            </>
          )}

          {isAlpha && (
            <>
              <ScalarSliderRow
                label="Probe radius"
                unit="Å"
                value={alpha.probeRadius}
                min={0.5}
                max={12}
                step={0.1}
                onPreview={(probeRadius) => {
                  modifier.setAlphaParams({ probeRadius });
                  onUpdate();
                }}
                onCommit={commit}
              />
              <ScalarSliderRow
                label="Smoothing"
                value={alpha.smoothing}
                min={0}
                max={10}
                step={1}
                showStepMarks
                format={(v) => v.toFixed(0)}
                onPreview={(smoothing) => {
                  modifier.setAlphaParams({ smoothing });
                  onUpdate();
                }}
                onCommit={commit}
              />
            </>
          )}

          {isGaussian && (
            <>
              <ScalarSliderRow
                label="Sigma"
                unit="Å"
                value={gaussian.sigma}
                min={0.1}
                max={5}
                step={0.05}
                onPreview={(sigma) => {
                  modifier.setGaussianParams({ sigma });
                  onUpdate();
                }}
                onCommit={commit}
              />
              <ScalarSliderRow
                label="Isovalue"
                value={gaussian.isovalue ?? 0}
                min={0}
                max={Math.max((gaussian.isovalue ?? 0) * 2, 1)}
                step={Math.max((gaussian.isovalue ?? 0.02) / 50, 0.001)}
                format={(v) => (v > 0 ? v.toFixed(3) : "Auto")}
                onPreview={(isovalue) => {
                  modifier.setGaussianParams({
                    isovalue: isovalue > 0 ? isovalue : null,
                  });
                  onUpdate();
                }}
                onCommit={commit}
              />
              <Field
                className={styles.content}
                label={{ children: "Cutoff", className: styles.label }}
              >
                <Input
                  appearance="underline"
                  contentAfter="Å"
                  id="ms-cutoff"
                  input={{ style: { textAlign: "end" } }}
                  type="number"
                  min={0}
                  step={0.1}
                  placeholder="Auto"
                  value={String(gaussian.cutoff ?? "")}
                  className={styles.input}
                  onChange={(e) => {
                    const raw = e.target.value.trim();
                    const n = Number(raw);
                    modifier.setGaussianParams({
                      cutoff: raw === "" || !Number.isFinite(n) ? null : n,
                    });
                    onUpdate();
                  }}
                  onBlur={commit}
                />
              </Field>
            </>
          )}

          {report && describeRun(report) && (
            <p className={styles.text}>{describeRun(report)}</p>
          )}
          {report?.resolutionClamped && (
            <p className={styles.text2}>
              Resolution coarsened to stay within the voxel limit
            </p>
          )}
          {(!!report?.tooManyAtoms || report?.degenerate) && (
            <ErrorBar
              sentence="Could not build the molecular surface."
              explanation={
                report.tooManyAtoms
                  ? `Alpha shape is limited to ${MAX_ALPHA_SHAPE_ATOMS.toLocaleString()} atoms. This frame has ${report.tooManyAtoms.toLocaleString()}. Choose a solvent surface.`
                  : isAlpha
                    ? "No tetrahedron survived the probe radius. Try a larger radius."
                    : "These atoms do not span a volume."
              }
            />
          )}
          {report?.usedFallbackRadius && !isGaussian && (
            <p className={styles.text2}>
              No element column — using a uniform radius
            </p>
          )}
        </>
      )}
    </fieldset>
  );
};
