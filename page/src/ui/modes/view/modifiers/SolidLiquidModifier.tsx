import {
  Field,
  Input,
  Label,
  makeStyles,
  Switch,
  tokens,
} from "@fluentui/react-components";
import type {
  SolidLiquidModifier as CoreSolidLiquidModifier,
  Molvis,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import type { ModifierPanelSurface } from "@/plugins/types";
import { ModifierColor } from "./ModifierColor";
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
  input: {
    height: "24px",
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
  },
  row2: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  label2: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
    width: "64px",
    flexShrink: "0",
  },
});

interface Props {
  modifier: CoreSolidLiquidModifier;
  app: Molvis | null;
  onUpdate: () => void;
  surface?: ModifierPanelSurface;
}

const PIPELINE_COPY = {
  running: "Computing solid–liquid labels…",
  success: "Solid–liquid updated",
  error: "Could not compute solid–liquid",
};

export const SolidLiquidModifier: React.FC<Props> = ({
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
  const showCompute = surface === "full" || surface === "compute";
  const showDraw = surface === "full" || surface === "draw";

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
            label={{ children: "ℓ", className: styles.label }}
          >
            <Input
              appearance="underline"
              id="sl-l"
              input={{ style: { textAlign: "end" } }}
              type="number"
              min={0}
              max={20}
              step={1}
              className={styles.input}
              value={String(modifier.l)}
              onChange={(e) => {
                modifier.setL(Number(e.target.value));
                onUpdate();
              }}
              onBlur={() => void applyPipeline()}
            />
          </Field>

          <ScalarSliderRow
            label="Neighbor cutoff"
            unit="Å"
            value={modifier.cutoff}
            min={0.5}
            max={12}
            step={0.1}
            onPreview={(cutoff) => {
              modifier.setCutoff(cutoff);
              onUpdate();
            }}
            onCommit={() => {
              void applyPipeline();
            }}
          />

          <Field
            className={styles.row}
            label={{ children: "Normalize Q", className: styles.label }}
          >
            <Switch
              checked={modifier.normalizeQ}
              onChange={(_, { checked: on }) => {
                modifier.setNormalizeQ(on);
                void applyPipeline();
              }}
            />
          </Field>
        </>
      )}

      {showDraw && (
        <>
          <Field
            className={styles.row}
            label={{ children: "Color scene", className: styles.label }}
          >
            <Switch
              checked={modifier.colorScene}
              onChange={(_, { checked: on }) => {
                modifier.setColorScene(on);
                void applyPipeline();
              }}
            />
          </Field>
          <div className={styles.row2}>
            <Label className={styles.label2}>Liquid</Label>
            <ModifierColor
              value={modifier.liquidColor}
              onChange={(hex) => {
                modifier.setLiquidColor(hex);
                void applyPipeline();
              }}
              label="Liquid color"
            />
          </div>
          <div className={styles.row2}>
            <Label className={styles.label2}>Solid</Label>
            <ModifierColor
              value={modifier.solidColor}
              onChange={(hex) => {
                modifier.setSolidColor(hex);
                void applyPipeline();
              }}
              label="Solid color"
            />
          </div>
        </>
      )}
    </fieldset>
  );
};
