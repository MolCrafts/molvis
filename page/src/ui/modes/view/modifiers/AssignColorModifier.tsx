import { Label, makeStyles, tokens } from "@fluentui/react-components";
import type {
  AssignColorModifier as CoreAssignColorModifier,
  Molvis,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { ModifierColor } from "./ModifierColor";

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
  grid: { display: "grid", gap: tokens.spacingHorizontalS },
  row2: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  text2: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
});

interface ModifierProps {
  modifier: CoreAssignColorModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Updating atom colors…",
  success: "Atom colors updated",
  error: "Could not update atom colors",
};

export const AssignColorModifier: React.FC<ModifierProps> = ({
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

  const handleColorChange = (color: string) => {
    modifier.setPrimaryColor(color);
    applyPipeline({ fullRebuild: true });
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <div className={styles.row}>
        <Label>Affected Atoms</Label>
        <span className={styles.text}>{modifier.selectedCount}</span>
      </div>

      <div className={styles.grid}>
        <Label htmlFor={`${modifier.id}-assign-color`}>Color</Label>
        <div className={styles.row2}>
          <ModifierColor
            label="Color"
            id={`${modifier.id}-assign-color`}
            value={modifier.primaryColor}
            onChange={(hex) => handleColorChange(hex)}
          />
          <div className={styles.text2}>
            {modifier.primaryColor.toUpperCase()}
          </div>
        </div>
      </div>
    </fieldset>
  );
};
