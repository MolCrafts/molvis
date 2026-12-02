import {
  Field,
  Input,
  makeStyles,
  Switch,
  tokens,
} from "@fluentui/react-components";

import type {
  CoordinationPolyhedraModifier as Core,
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
  input: { height: "24px", width: "100%", padding: tokens.spacingHorizontalXS },
});

interface Props {
  modifier: Core;
  app: Molvis | null;
  onUpdate: () => void;
  surface?: ModifierPanelSurface;
}

export const CoordinationPolyhedraModifier: React.FC<Props> = ({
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
      running: "Building polyhedra…",
      success: "Polyhedra updated",
      error: "Could not build polyhedra",
    },
  );
  const showCompute = surface === "full" || surface === "compute";
  const showDraw = surface === "full" || surface === "draw";

  return (
    <fieldset disabled={!app || pipelineRunning} className={styles.fieldset}>
      {showCompute && (
        <>
          <ScalarSliderRow
            label="Cutoff"
            unit="Å"
            value={modifier.cutoff}
            min={0.5}
            max={8}
            step={0.1}
            onPreview={(c) => {
              modifier.setCutoff(c);
              onUpdate();
            }}
            onCommit={() => void applyPipeline()}
          />
          <Field
            className={styles.row}
            label={{
              children: "Only selection as centers",
              className: styles.label,
            }}
          >
            <Switch
              checked={modifier.onlySelection}
              onChange={(_, { checked: on }) => {
                modifier.setOnlySelection(on);
                void applyPipeline();
              }}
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
              className={styles.input}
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
