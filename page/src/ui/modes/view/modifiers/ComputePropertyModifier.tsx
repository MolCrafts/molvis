import { Field, Input, makeStyles, tokens } from "@fluentui/react-components";

import type {
  ComputePropertyModifier as Core,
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
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input2: {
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

export const ComputePropertyModifier: React.FC<Props> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    {
      running: "Computing property…",
      success: "Property computed",
      error: "Could not compute property",
    },
  );
  return (
    <fieldset disabled={!app || pipelineRunning} className={styles.fieldset}>
      <Field
        className={styles.content}
        label={{ children: "Expression", className: styles.label }}
      >
        <Input
          appearance="underline"
          className={styles.input}
          placeholder="sqrt(x^2 + y^2)"
          title="Arithmetic over atom columns; a condition counts 1"
          defaultValue={modifier.expression}
          onBlur={(e) => {
            modifier.setExpression(e.target.value);
            void applyPipeline();
          }}
        />
      </Field>
      <Field
        className={styles.content}
        label={{ children: "Output column", className: styles.label }}
      >
        <Input
          appearance="underline"
          className={styles.input2}
          defaultValue={modifier.outputColumn}
          onBlur={(e) => {
            modifier.setOutputColumn(e.target.value);
            void applyPipeline();
          }}
        />
      </Field>
    </fieldset>
  );
};
