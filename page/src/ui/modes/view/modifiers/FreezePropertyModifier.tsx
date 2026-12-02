import { Field, Input, makeStyles, tokens } from "@fluentui/react-components";

import type {
  FreezePropertyModifier as Core,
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
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
});

interface Props {
  modifier: Core;
  app: Molvis | null;
  onUpdate: () => void;
}

export const FreezePropertyModifier: React.FC<Props> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    {
      running: "Freezing property…",
      success: "Property frozen",
      error: "Could not freeze property",
    },
  );
  return (
    <fieldset disabled={!app || pipelineRunning} className={styles.fieldset}>
      <Field
        className={styles.content}
        label={{ children: "Column", className: styles.label }}
      >
        <Input
          appearance="underline"
          className={styles.input}
          defaultValue={modifier.column}
          placeholder="e.g. x or Compute"
          onBlur={(e) => {
            modifier.setColumn(e.target.value);
            modifier.clearFreeze();
            void applyPipeline();
          }}
        />
      </Field>
    </fieldset>
  );
};
