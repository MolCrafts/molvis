import { Field, Input, makeStyles, tokens } from "@fluentui/react-components";

import type {
  SmoothTrajectoryModifier as Core,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";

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
});

interface Props {
  modifier: Core;
  app: Molvis | null;
  onUpdate: () => void;
}

export const SmoothTrajectoryModifier: React.FC<Props> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    {
      running: "Smoothing trajectory…",
      success: "Trajectory smoothed",
      error: "Could not smooth trajectory",
    },
  );
  return (
    <fieldset disabled={!app || pipelineRunning} className={styles.fieldset}>
      <Field
        className={styles.content}
        label={{ children: "Window half-width", className: styles.label }}
      >
        <Input
          appearance="underline"
          input={{ style: { textAlign: "end" } }}
          type="number"
          min={0}
          max={50}
          step={1}
          className={styles.input}
          value={String(modifier.windowHalf)}
          onChange={(e) => {
            modifier.setWindowHalf(Number(e.target.value));
            onUpdate();
          }}
          onBlur={() => void applyPipeline()}
        />
      </Field>
    </fieldset>
  );
};
