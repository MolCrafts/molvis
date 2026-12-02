import { Label, makeStyles, Switch, tokens } from "@fluentui/react-components";

import type {
  SelectModifier as CoreSelectModifier,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { SelectionHighlightColor } from "./SelectionHighlightColor";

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
  row2: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
});

interface ModifierProps {
  modifier: CoreSelectModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Updating selection highlighting…",
  success: "Selection highlighting updated",
  error: "Could not update selection highlighting",
};

export const SelectModifierProps: React.FC<ModifierProps> = ({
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

  const handleToggleHighlight = (checked: boolean) => {
    modifier.highlight = checked;
    applyPipeline({ fullRebuild: true });
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <div className={styles.row}>
        <Label>ID</Label>
        <span className={styles.text}>{modifier.id}</span>
      </div>

      <div className={styles.row}>
        <Label>Selection</Label>
        <span className={styles.text}>{modifier.selectionSummary}</span>
      </div>

      <div className={styles.row}>
        <Label>Mode</Label>
        <span className={styles.text}>{modifier.mode}</span>
      </div>

      <div className={styles.row2}>
        <Label className={styles.label}>Show highlight</Label>
        <Switch
          aria-label="Show selection highlight"
          checked={modifier.highlight}
          onChange={(_, { checked }) => handleToggleHighlight(checked === true)}
        />
      </div>

      <SelectionHighlightColor
        modifier={modifier}
        app={app}
        onUpdate={onUpdate}
      />
    </fieldset>
  );
};
