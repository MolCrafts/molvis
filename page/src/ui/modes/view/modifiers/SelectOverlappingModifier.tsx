import { makeStyles, tokens } from "@fluentui/react-components";

import type {
  SelectOverlappingModifier as Core,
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
});

interface Props {
  modifier: Core;
  app: Molvis | null;
  onUpdate: () => void;
}

export const SelectOverlappingModifier: React.FC<Props> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    {
      running: "Selecting overlapping…",
      success: "Overlapping selection updated",
      error: "Could not select overlapping",
    },
  );
  return (
    <fieldset disabled={!app || pipelineRunning} className={styles.fieldset}>
      <ScalarSliderRow
        label="Cutoff"
        unit="Å"
        value={modifier.cutoff}
        min={0.05}
        max={5}
        step={0.05}
        onPreview={(c) => {
          modifier.setCutoff(c);
          onUpdate();
        }}
        onCommit={() => void applyPipeline()}
      />

      <SelectionHighlightColor
        modifier={modifier}
        app={app}
        onUpdate={onUpdate}
      />
    </fieldset>
  );
};
