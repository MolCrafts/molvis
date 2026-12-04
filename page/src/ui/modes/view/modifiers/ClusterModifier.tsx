import {
  Field,
  Input,
  Label,
  makeStyles,
  Switch,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import type { ClusterModifier as Core, Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useEffect, useState } from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import type { ModifierPanelSurface } from "@/plugins/types";
import { modifierFieldGrid } from "./modifier-field-grid";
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
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  text: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  grid: {
    ...modifierFieldGrid,
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalXS,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
  },
});

interface Props {
  modifier: Core;
  app: Molvis | null;
  onUpdate: () => void;
  surface?: ModifierPanelSurface;
}

export const ClusterModifier: React.FC<Props> = ({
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
      running: "Computing clusters…",
      success: "Clusters updated",
      error: "Could not compute clusters",
    },
  );
  const showCompute = surface === "full" || surface === "compute";
  const showDraw = surface === "full" || surface === "draw";

  // String draft so the user can clear the field while typing (type=number
  // controlled with value={1} refuses to delete the last digit).
  const [maskIdText, setMaskIdText] = useState(String(modifier.slot));
  useEffect(() => {
    setMaskIdText(String(modifier.slot));
  }, [modifier.slot]);

  const commitMaskId = () => {
    const n = Number.parseInt(maskIdText, 10);
    if (Number.isFinite(n) && n >= 1) {
      modifier.setSlot(n);
    } else {
      setMaskIdText(String(modifier.slot));
    }
    onUpdate();
    void applyPipeline();
  };

  return (
    <fieldset disabled={!app || pipelineRunning} className={styles.fieldset}>
      {showCompute && (
        <>
          <div className={styles.content}>
            <Label className={styles.label} htmlFor="cluster-mask-id">
              Mask id
            </Label>
            <Input
              appearance="underline"
              id="cluster-mask-id"
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              className={styles.input}
              value={maskIdText}
              onChange={(e) => setMaskIdText(e.target.value)}
              onBlur={commitMaskId}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.currentTarget.blur();
                }
              }}
              aria-label="Mask id"
            />
            <p className={styles.text}>{modifier.columnName}</p>
          </div>

          <div className={styles.content}>
            <Label className={styles.label}>Connectivity</Label>
            <div className={styles.grid}>
              <ToggleButton
                checked={modifier.mode === "cutoff"}
                onClick={() => {
                  modifier.setMode("cutoff");
                  void applyPipeline();
                }}
                appearance="subtle"
                size="small"
              >
                Cutoff
              </ToggleButton>
              <ToggleButton
                checked={modifier.mode === "bonds"}
                onClick={() => {
                  modifier.setMode("bonds");
                  void applyPipeline();
                }}
                appearance="subtle"
                size="small"
              >
                Bonds
              </ToggleButton>
            </div>
          </div>

          {modifier.mode === "cutoff" && (
            <ScalarSliderRow
              label="Cutoff"
              unit="Å"
              value={modifier.rMax}
              min={0.4}
              max={12}
              step={0.1}
              onPreview={(v) => {
                modifier.setRMax(v);
                onUpdate();
              }}
              onCommit={() => void applyPipeline({ fullRebuild: true })}
            />
          )}
        </>
      )}
      {showDraw && (
        <Field
          className={styles.row}
          label={{ children: "Color by cluster", className: styles.label }}
        >
          <Switch
            checked={modifier.colorScene}
            onChange={(_, { checked: on }) => {
              modifier.setColorScene(on);
              void applyPipeline({ fullRebuild: true });
            }}
          />
        </Field>
      )}
    </fieldset>
  );
};
