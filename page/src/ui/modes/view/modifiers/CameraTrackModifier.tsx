import { Field, makeStyles, Switch, tokens } from "@fluentui/react-components";

import type {
  CameraTrackModifier as Core,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import type { ModifierPanelSurface } from "@/plugins/types";
import { ScalarSliderRow } from "./ScalarSliderRow";

const useStyles = makeStyles({
  fieldset: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
  },
  text: {
    paddingInline: tokens.spacingHorizontalXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorNeutralForeground2,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
    paddingInline: tokens.spacingHorizontalXS,
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
});

interface Props {
  modifier: Core;
  app: Molvis | null;
  onUpdate: () => void;
  surface?: ModifierPanelSurface;
}

/**
 * Property panel for the Camera track pipeline step.
 * Playback is driven on the render loop; disabling/deleting the step stops it.
 */
export const CameraTrackModifier: React.FC<Props> = ({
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
      running: "Updating camera track…",
      success: "Camera track updated",
      error: "Could not update camera track",
    },
  );

  // Draw-only visual step — no compute surface.
  if (surface === "compute") return null;

  return (
    <fieldset disabled={!app || pipelineRunning} className={styles.fieldset}>
      <p className={styles.text}>
        {modifier.keys.length} keys
        {modifier.isPlaying ? " · playing" : " · stopped"}
        {" · "}
        {(modifier.duration / Math.max(modifier.rate, 1e-6)).toFixed(1)}s/lap
      </p>
      <Field
        className={styles.row}
        label={{ children: "Loop", className: styles.label }}
      >
        <Switch
          checked={modifier.loop}
          onChange={(_, { checked: on }) => {
            modifier.setLoop(on);
            void applyPipeline();
          }}
        />
      </Field>
      <ScalarSliderRow
        label="Duration (content s)"
        value={modifier.duration}
        min={1}
        max={60}
        step={0.5}
        onPreview={(v) => {
          modifier.setDuration(v);
          onUpdate();
        }}
        onCommit={() => void applyPipeline()}
      />
      <ScalarSliderRow
        label="Speed rate"
        value={modifier.rate}
        min={0.1}
        max={4}
        step={0.1}
        unit="×"
        onPreview={(v) => {
          modifier.setRate(v);
          onUpdate();
        }}
        onCommit={() => void applyPipeline()}
      />
    </fieldset>
  );
};
