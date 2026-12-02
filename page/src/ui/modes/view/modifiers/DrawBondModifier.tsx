import { Button, makeStyles, tokens } from "@fluentui/react-components";

import type {
  DrawBondModifier as CoreDrawBondModifier,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { RepresentationSelectRow } from "./RepresentationSelectRow";
import { ScalarSliderRow } from "./ScalarSliderRow";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  button: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightRegular,
    color: tokens.colorNeutralForeground2,
  },
});

interface DrawBondModifierProps {
  modifier: CoreDrawBondModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Updating bond radii…",
  success: "Bond radii updated",
  error: "Could not update bond radii",
};

export const DrawBondModifier: React.FC<DrawBondModifierProps> = ({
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
  const styleDefault = app?.styleManager.getBondStyle(1).radius ?? 0.15;
  const display = modifier.radius ?? styleDefault;
  const isOverride = modifier.radius !== undefined;

  const reset = () => {
    if (!isOverride) return;
    modifier.radius = undefined;
    applyPipeline();
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <RepresentationSelectRow app={app} />

      <ScalarSliderRow
        label="Radius"
        value={display}
        min={0.02}
        max={0.5}
        step={0.005}
        format={(v) => v.toFixed(3)}
        onPreview={(v) => {
          modifier.radius = v;
          onUpdate();
        }}
        onCommit={(v) => {
          modifier.radius = v;
          applyPipeline();
        }}
        accessory={
          <Button
            onClick={reset}
            disabled={!isOverride}
            className={styles.button}
            title="Use representation default"
            appearance="subtle"
            size="small"
          >
            {isOverride ? "reset" : "default"}
          </Button>
        }
      />
    </fieldset>
  );
};
