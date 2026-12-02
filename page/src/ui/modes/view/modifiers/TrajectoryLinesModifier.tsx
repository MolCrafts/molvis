import {
  Field,
  Input,
  makeStyles,
  Switch,
  tokens,
} from "@fluentui/react-components";

import type {
  TrajectoryLinesModifier as Core,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import type { ModifierPanelSurface } from "@/plugins/types";
import { ScalarSliderRow } from "./ScalarSliderRow";

const useStyles = makeStyles({
  fieldset: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalSNudge },
  },
  input: {
    height: "24px",
  },
  input2: {
    height: "24px",
    width: "100%",
    padding: tokens.spacingHorizontalXS,
  },
});

interface Props {
  modifier: Core;
  app: Molvis | null;
  onUpdate: () => void;
  surface?: ModifierPanelSurface;
}

export const TrajectoryLinesModifier: React.FC<Props> = ({
  modifier,
  app,
  onUpdate,
  surface = "full",
}) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    {
      running: "Building trajectory lines…",
      success: "Trajectory lines updated",
      error: "Could not build trajectory lines",
    },
  );
  const showCompute = surface === "full" || surface === "compute";
  const showDraw = surface === "full" || surface === "draw";

  return (
    <fieldset disabled={!app || pipelineRunning} className={styles.fieldset}>
      {showCompute && (
        <>
          <Field
            className={styles.row}
            label={{ children: "Prefer selection", className: styles.label }}
          >
            <Switch
              checked={modifier.onlySelection}
              onChange={(_, { checked: on }) => {
                modifier.setOnlySelection(on);
                void applyPipeline();
              }}
            />
          </Field>
          <Field
            className={styles.content}
            label={{ children: "Max atoms", className: styles.label }}
          >
            <Input
              appearance="underline"
              input={{ style: { textAlign: "end" } }}
              type="number"
              min={1}
              max={5000}
              className={styles.input}
              value={String(modifier.maxAtoms)}
              onChange={(e) => {
                modifier.setMaxAtoms(Number(e.target.value));
                onUpdate();
              }}
              onBlur={() => void applyPipeline()}
            />
          </Field>
          <Field
            className={styles.content}
            label={{ children: "Frame stride", className: styles.label }}
          >
            <Input
              appearance="underline"
              input={{ style: { textAlign: "end" } }}
              type="number"
              min={1}
              max={100}
              className={styles.input}
              value={String(modifier.frameStride)}
              onChange={(e) => {
                modifier.setFrameStride(Number(e.target.value));
                onUpdate();
              }}
              onBlur={() => void applyPipeline()}
            />
          </Field>
        </>
      )}
      {showDraw && (
        <>
          <Field
            className={styles.content}
            label={{ children: "Color", className: styles.label }}
          >
            <Input
              appearance="underline"
              className={styles.input2}
              value={modifier.color}
              onChange={(e) => {
                modifier.setColor(e.target.value);
                void applyPipeline();
              }}
              input={{ type: "color" }}
            />
          </Field>
          <ScalarSliderRow
            label="Opacity"
            value={modifier.opacity}
            min={0}
            max={1}
            step={0.05}
            onPreview={(o) => {
              modifier.setOpacity(o);
              onUpdate();
            }}
            onCommit={() => void applyPipeline()}
          />
        </>
      )}
    </fieldset>
  );
};
