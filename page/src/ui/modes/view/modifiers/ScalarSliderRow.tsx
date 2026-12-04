import { Field, makeStyles, Slider, tokens } from "@fluentui/react-components";
import type React from "react";
import { NumericSetting } from "@/ui/layout/NumericSetting";
import { modifierFieldGrid } from "./modifier-field-grid";

const useStyles = makeStyles({
  row: {
    ...modifierFieldGrid,
    gridTemplateColumns: "minmax(0,1fr) 6rem",
    alignItems: "end",
    gap: tokens.spacingHorizontalS,
  },
});

interface ScalarSliderRowProps {
  label: string;
  unit?: string;
  value: number;
  min: number;
  max: number;
  step: number;
  showStepMarks?: boolean;
  /** Optional formatter for the readout shown next to the label. */
  format?: (value: number) => string;
  /** Called for both range and number-input changes; only the final
   *  pipeline trigger is the caller's responsibility. */
  onPreview: (value: number) => void;
  /** Called once on commit (range release / number-input blur or enter)
   *  — use this to trigger a pipeline run. */
  onCommit: (value: number) => void;
  /** Right-side accessory (e.g. the bond panel's "reset to default"). */
  accessory?: React.ReactNode;
}

export const ScalarSliderRow: React.FC<ScalarSliderRowProps> = ({
  label,
  unit,
  value,
  min,
  max,
  step,
  showStepMarks,
  format,
  onPreview,
  onCommit,
  accessory,
}) => {
  const styles = useStyles();

  return (
    <div className={styles.row}>
      <Field label={label} hint={format?.(value)}>
        <Slider
          aria-label={`${label} slider`}
          value={value}
          min={min}
          max={max}
          {...(showStepMarks ? { step } : { input: { step } })}
          onChange={(_, data) => onPreview(data.value)}
          onPointerUp={(event) => onCommit(event.currentTarget.valueAsNumber)}
          onKeyUp={(event) => onCommit(event.currentTarget.valueAsNumber)}
        />
      </Field>
      <NumericSetting
        inline
        unit={unit}
        label={`${label} value`}
        value={value}
        min={min}
        max={max}
        step={step}
        onCommit={(next) => {
          onPreview(next);
          onCommit(next);
        }}
      />
      {accessory}
    </div>
  );
};
