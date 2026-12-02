import { Field, makeStyles, Switch, tokens } from "@fluentui/react-components";

import type {
  CenterOfMassModifier as Core,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { ClusterMaskSelect } from "@/components/viewer/ClusterMaskSelect";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import type { ModifierPanelSurface } from "@/plugins/types";
import { ScalarSliderRow } from "./ScalarSliderRow";

const useStyles = makeStyles({
  fieldset: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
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

export const CenterOfMassModifier: React.FC<Props> = ({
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
      running: "Updating centers of mass…",
      success: "COM markers updated",
      error: "Could not compute centers of mass",
    },
  );
  const showCompute = surface === "full" || surface === "compute";
  const showDraw = surface === "full" || surface === "draw";

  return (
    <fieldset disabled={!app || pipelineRunning} className={styles.fieldset}>
      {showCompute && (
        <>
          <ClusterMaskSelect
            app={app}
            value={modifier.maskColumn}
            onChange={(col) => {
              modifier.setMaskColumn(col);
              void applyPipeline();
            }}
          />
          <Field
            className={styles.row}
            label={{
              children: "Use mass column when present",
              className: styles.label,
            }}
          >
            <Switch
              checked={modifier.useMassColumn}
              onChange={(_, { checked: on }) => {
                modifier.setUseMassColumn(on);
                void applyPipeline();
              }}
            />
          </Field>
        </>
      )}
      {showDraw && (
        <ScalarSliderRow
          label="Marker radius"
          unit="Å"
          value={modifier.markerRadius}
          min={0.1}
          max={2}
          step={0.05}
          onPreview={(v) => {
            modifier.setMarkerRadius(v);
            onUpdate();
          }}
          onCommit={() => void applyPipeline()}
        />
      )}
    </fieldset>
  );
};
