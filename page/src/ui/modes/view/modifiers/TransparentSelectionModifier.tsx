import {
  Field,
  Input,
  Label,
  makeStyles,
  tokens,
} from "@fluentui/react-components";

import type {
  TransparentSelectionModifier as CoreTransparentSelectionModifier,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalL },
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  text: {
    fontFamily: tokens.fontFamilyMonospace,
    color: tokens.colorNeutralForeground2,
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input: {
    height: "24px",
    paddingInline: tokens.spacingHorizontalS,
  },
});

interface ModifierProps {
  modifier: CoreTransparentSelectionModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Updating selection transparency…",
  success: "Selection transparency updated",
  error: "Could not update selection transparency",
};

export const TransparentSelectionModifier: React.FC<ModifierProps> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    PIPELINE_COPY,
  );

  const apply = (value: string) => {
    const num = Number(value);
    if (!Number.isFinite(num)) return;
    modifier.opacity = Math.max(0.02, Math.min(1.0, num));
    applyPipeline({ fullRebuild: true });
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <div className={styles.row}>
        <Label>Affected Atoms</Label>
        <span className={styles.text}>{modifier.selectedCount}</span>
      </div>

      <Field
        className={styles.content}
        label={{ children: "Transparency", className: styles.label }}
      >
        <Input
          appearance="underline"
          aria-label="Selection transparency"
          input={{ style: { textAlign: "end" } }}
          type="number"
          min={0}
          max={0.98}
          step={0.05}
          defaultValue={String(1 - modifier.opacity)}
          onBlur={(e) => {
            const t = Number(e.target.value);
            if (!Number.isFinite(t)) return;
            apply(String(1 - t));
          }}
          className={styles.input}
        />
      </Field>
    </fieldset>
  );
};
