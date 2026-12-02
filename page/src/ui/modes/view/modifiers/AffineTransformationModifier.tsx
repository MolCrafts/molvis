import {
  Field,
  Input,
  makeStyles,
  Switch,
  tokens,
} from "@fluentui/react-components";
import type {
  AffineTransformationModifier as CoreAffine,
  Molvis,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { modifierFieldGrid } from "./modifier-field-grid";
import { ScalarSliderRow } from "./ScalarSliderRow";

const useStyles = makeStyles({
  fieldset: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
  },
  grid: {
    ...modifierFieldGrid,
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalSNudge,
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
});

interface Props {
  modifier: CoreAffine;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Applying affine transformation…",
  success: "Affine transformation applied",
  error: "Could not apply affine transformation",
};

export const AffineTransformationModifier: React.FC<Props> = ({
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
  const scale = modifier.matrix[0]; // uniform scale shortcut when diagonal

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <ScalarSliderRow
        label="Uniform scale"
        value={scale}
        min={0.1}
        max={5}
        step={0.05}
        onPreview={(s) => {
          modifier.setUniformScale(s);
          onUpdate();
        }}
        onCommit={() => {
          void applyPipeline();
        }}
      />

      <div className={styles.grid}>
        {(["tx", "ty", "tz"] as const).map((key, i) => (
          <Input
            appearance="underline"
            key={key}
            contentBefore={key.slice(1).toUpperCase()}
            aria-label={key}
            contentAfter="Å"
            input={{ style: { textAlign: "end" } }}
            type="number"
            step={0.1}
            className={styles.input}
            value={String(modifier.translation[i])}
            onChange={(e) => {
              const v = Number(e.target.value);
              if (!Number.isFinite(v)) return;
              const t: [number, number, number] = [...modifier.translation] as [
                number,
                number,
                number,
              ];
              t[i] = v;
              modifier.setTranslation(t);
              onUpdate();
            }}
            onBlur={() => void applyPipeline()}
          />
        ))}
      </div>

      <Field
        className={styles.row}
        label={{
          children: "Transform simulation cell",
          className: styles.label,
        }}
      >
        <Switch
          checked={modifier.transformCell}
          onChange={(_, { checked: on }) => {
            modifier.setTransformCell(on);
            void applyPipeline();
          }}
        />
      </Field>
    </fieldset>
  );
};
