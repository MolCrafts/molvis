import {
  Field,
  Input,
  makeStyles,
  Switch,
  tokens,
} from "@fluentui/react-components";

import type {
  SteinhardtOrderModifier as CoreSteinhardtOrderModifier,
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
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
  },
});

interface Props {
  modifier: CoreSteinhardtOrderModifier;
  app: Molvis | null;
  onUpdate: () => void;
  surface?: ModifierPanelSurface;
}

const PIPELINE_COPY = {
  running: "Computing Steinhardt order…",
  success: "Steinhardt order updated",
  error: "Could not compute Steinhardt order",
};

export const SteinhardtOrderModifier: React.FC<Props> = ({
  modifier,
  app,
  onUpdate,
  surface = "full",
}) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    PIPELINE_COPY,
  );
  const showCompute = surface === "full" || surface === "compute";
  const showDraw = surface === "full" || surface === "draw";

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      {showCompute && (
        <>
          <Field
            className={styles.content}
            label={{
              children: "ℓ values (comma-separated)",
              className: styles.label,
            }}
          >
            <Input
              appearance="underline"
              id="steinhardt-l"
              className={styles.input}
              defaultValue={modifier.lValues.join(",")}
              onBlur={(e) => {
                const parts = e.target.value
                  .split(/[,\s]+/)
                  .map((s) => Number(s))
                  .filter((n) => Number.isFinite(n));
                if (parts.length === 0) return;
                modifier.setLValues(parts);
                void applyPipeline();
              }}
            />
          </Field>

          <ScalarSliderRow
            label="Neighbor cutoff"
            unit="Å"
            value={modifier.cutoff}
            min={0.5}
            max={12}
            step={0.1}
            onPreview={(cutoff) => {
              modifier.setCutoff(cutoff);
              onUpdate();
            }}
            onCommit={() => {
              void applyPipeline();
            }}
          />

          <Field
            className={styles.row}
            label={{
              children: "Averaged (Lechner–Dellago)",
              className: styles.label,
            }}
          >
            <Switch
              checked={modifier.average}
              onChange={(_, { checked: on }) => {
                modifier.setAverage(on);
                void applyPipeline();
              }}
            />
          </Field>

          <Field
            className={styles.row}
            label={{ children: "Also write Wℓ", className: styles.label }}
          >
            <Switch
              checked={modifier.wl}
              onChange={(_, { checked: on }) => {
                modifier.setWl(on);
                void applyPipeline();
              }}
            />
          </Field>
        </>
      )}

      {showDraw && (
        <>
          <Field
            className={styles.row}
            label={{ children: "Color scene", className: styles.label }}
          >
            <Switch
              checked={modifier.colorScene}
              onChange={(_, { checked: on }) => {
                modifier.setColorScene(on);
                void applyPipeline();
              }}
            />
          </Field>

          {modifier.colorScene && (
            <Field
              className={styles.content}
              label={{ children: "Color by ℓ", className: styles.label }}
            >
              <Input
                appearance="underline"
                id="steinhardt-color-l"
                input={{ style: { textAlign: "end" } }}
                type="number"
                min={0}
                max={20}
                step={1}
                className={styles.input}
                value={String(modifier.colorL)}
                onChange={(e) => {
                  modifier.setColorL(Number(e.target.value));
                  onUpdate();
                }}
                onBlur={() => void applyPipeline()}
              />
            </Field>
          )}
        </>
      )}
    </fieldset>
  );
};
