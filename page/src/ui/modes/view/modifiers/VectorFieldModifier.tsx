import {
  Field,
  Input,
  Label,
  makeStyles,
  Select,
  tokens,
} from "@fluentui/react-components";
import type {
  VectorFieldModifier as CoreVectorFieldModifier,
  Molvis,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useMemo } from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import type { ModifierPanelSurface } from "@/plugins/types";
import { modifierFieldGrid } from "./modifier-field-grid";
import { ScalarSliderRow } from "./ScalarSliderRow";

const useStyles = makeStyles({
  fieldset: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalSNudge },
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  grid: {
    ...modifierFieldGrid,
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalSNudge,
  },
  input: { height: "24px", width: "100%", padding: tokens.spacingHorizontalXS },
});

interface VectorFieldModifierProps {
  modifier: CoreVectorFieldModifier;
  app: Molvis | null;
  onUpdate: () => void;
  surface?: ModifierPanelSurface;
}

const PIPELINE_COPY = {
  running: "Updating vector field…",
  success: "Vector field updated",
  error: "Could not update vector field",
};

const COLOR_MODES = ["magnitude", "direction", "uniform"] as const;

export const VectorFieldModifier: React.FC<VectorFieldModifierProps> = ({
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
  const cfg = modifier.config;
  const showCompute = surface === "full" || surface === "compute";
  const showDraw = surface === "full" || surface === "draw";

  const floatColumns = useMemo(() => {
    const frame = app?.frame;
    if (!frame?.has("atoms")) return [] as string[];
    const atoms = frame.get("atoms");
    return atoms.keys().filter((k) => atoms.dtype(k) === "f64");
  }, [app]);

  const setCol = (key: "vxCol" | "vyCol" | "vzCol", value: string) => {
    modifier.updateConfig({ [key]: value });
    void applyPipeline();
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      {showCompute && (
        <div className={styles.content}>
          <Label className={styles.label}>Vx / Vy / Vz columns</Label>
          <div className={styles.grid}>
            {(["vxCol", "vyCol", "vzCol"] as const).map((key, _i) => (
              <Select
                appearance="underline"
                key={key}
                value={cfg[key]}
                onChange={(_, { value: v }) => setCol(key, v)}
                className={styles.label}
                aria-label={key}
              >
                {(floatColumns.length > 0 ? floatColumns : [cfg[key]]).map(
                  (col) => (
                    <option key={col} value={col}>
                      {col}
                    </option>
                  ),
                )}
              </Select>
            ))}
          </div>
        </div>
      )}

      {showDraw && (
        <>
          <ScalarSliderRow
            label="Scale"
            value={cfg.scale}
            min={0.001}
            max={10}
            step={0.01}
            onPreview={(scale) => {
              modifier.updateConfig({ scale });
              onUpdate();
            }}
            onCommit={() => {
              void applyPipeline();
            }}
          />

          <Field
            className={styles.content}
            label={{ children: "Color mode", className: styles.label }}
          >
            <Select
              appearance="underline"
              value={cfg.colorMode}
              onChange={(_, { value: v }) => {
                modifier.updateConfig({
                  colorMode: v as (typeof COLOR_MODES)[number],
                });
                void applyPipeline();
              }}
              className={styles.label}
            >
              {COLOR_MODES.map((m) => (
                <option key={m} value={m}>
                  {m}
                </option>
              ))}
            </Select>
          </Field>

          {cfg.colorMode === "uniform" && (
            <Field
              className={styles.content}
              label={{ children: "Color", className: styles.label }}
            >
              <Input
                appearance="underline"
                id="vf-color"
                value={cfg.color}
                className={styles.input}
                onChange={(e) => {
                  modifier.updateConfig({ color: e.target.value });
                  void applyPipeline();
                }}
                input={{ type: "color" }}
              />
            </Field>
          )}
        </>
      )}
    </fieldset>
  );
};
