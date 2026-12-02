import { Field, Input, makeStyles, tokens } from "@fluentui/react-components";

import type {
  EditTypesModifier as Core,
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

export const EditTypesModifier: React.FC<Props> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    {
      running: "Editing types…",
      success: "Types updated",
      error: "Could not edit types",
    },
  );
  return (
    <fieldset disabled={!app || pipelineRunning} className={styles.fieldset}>
      <Field
        className={styles.content}
        label={{ children: "Element", className: styles.label }}
      >
        <Input
          appearance="underline"
          className={styles.input}
          defaultValue={modifier.element ?? ""}
          placeholder="C"
          onBlur={(e) => {
            modifier.setElement(e.target.value || null);
            void applyPipeline();
          }}
        />
      </Field>
      <Field
        className={styles.content}
        label={{ children: "Type", className: styles.label }}
      >
        <Input
          appearance="underline"
          className={styles.input}
          defaultValue={modifier.typeValue ?? ""}
          placeholder="optional"
          onBlur={(e) => {
            modifier.setTypeValue(e.target.value || null);
            void applyPipeline();
          }}
        />
      </Field>
    </fieldset>
  );
};
