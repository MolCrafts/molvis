import { Field, makeStyles, Select, tokens } from "@fluentui/react-components";

import type {
  ExpandSelectionModifier as CoreExpandSelectionModifier,
  ExpandSelectionMode,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { ScalarSliderRow } from "./ScalarSliderRow";
import { SelectionHighlightColor } from "./SelectionHighlightColor";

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
});

interface Props {
  modifier: CoreExpandSelectionModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Expanding selection…",
  success: "Selection expanded",
  error: "Could not expand selection",
};

const MODES: ExpandSelectionMode[] = ["cutoff", "bonds", "both"];

export const ExpandSelectionModifier: React.FC<Props> = ({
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

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <Field
        className={styles.content}
        label={{ children: "Mode", className: styles.label }}
      >
        <Select
          appearance="underline"
          value={modifier.mode}
          onChange={(_, { value: v }) => {
            modifier.mode = v as ExpandSelectionMode;
            void applyPipeline();
          }}
          className={styles.label}
        >
          {MODES.map((m) => (
            <option key={m} value={m}>
              {m}
            </option>
          ))}
        </Select>
      </Field>
      {(modifier.mode === "cutoff" || modifier.mode === "both") && (
        <ScalarSliderRow
          label="Cutoff"
          unit="Å"
          value={modifier.cutoff}
          min={0.5}
          max={12}
          step={0.1}
          onPreview={(cutoff) => {
            modifier.cutoff = cutoff;
            onUpdate();
          }}
          onCommit={() => {
            void applyPipeline();
          }}
        />
      )}

      <SelectionHighlightColor
        modifier={modifier}
        app={app}
        onUpdate={onUpdate}
      />
    </fieldset>
  );
};
