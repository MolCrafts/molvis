import {
  Button,
  Label,
  makeStyles,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { ArrowCounterclockwiseRegular } from "@fluentui/react-icons";
import type { Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { DEFAULT_SELECTION_HIGHLIGHT } from "@/ui/layout/scene-backgrounds";
import { ModifierColor } from "./ModifierColor";

const useStyles = makeStyles({
  grid: { display: "grid", gap: tokens.spacingHorizontalS },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  text: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  button: { marginLeft: "auto" },
});

interface SelectionHighlightColorProps {
  modifier: { id: string; highlightColor: string | null };
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Updating selection highlight color…",
  success: "Selection highlight color updated",
  error: "Could not update selection highlight color",
};

/**
 * Shared color override for selection-producer property panels. A null
 * `highlightColor` falls back to the theme selection color; picking a color
 * sets the override, and the reset control restores the theme default.
 */
export const SelectionHighlightColor: React.FC<
  SelectionHighlightColorProps
> = ({ modifier, app, onUpdate }) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    PIPELINE_COPY,
  );

  const themeDefault =
    app?.styleManager?.getTheme()?.selectionColor ??
    DEFAULT_SELECTION_HIGHLIGHT;
  const color = modifier.highlightColor ?? themeDefault;
  const isCustom = modifier.highlightColor !== null;

  const handleColorChange = (value: string) => {
    modifier.highlightColor = value;
    applyPipeline();
  };

  const handleReset = () => {
    modifier.highlightColor = null;
    applyPipeline();
  };

  return (
    <div className={styles.grid}>
      <Label htmlFor={`${modifier.id}-highlight-color`}>Highlight Color</Label>
      <div className={styles.row}>
        <ModifierColor
          id={`${modifier.id}-highlight-color`}
          value={color}
          disabled={!app || pipelineRunning}
          onChange={(hex) => handleColorChange(hex)}
          label="Selection highlight color"
        />
        <div className={styles.text}>{color.toUpperCase()}</div>
        {isCustom ? (
          <Tooltip
            content="Reset highlight color to theme default"
            relationship="label"
          >
            <Button
              className={styles.button}
              icon={<ArrowCounterclockwiseRegular />}
              onClick={handleReset}
              disabled={!app || pipelineRunning}
              appearance="subtle"
              size="small"
            />
          </Tooltip>
        ) : null}
      </div>
    </div>
  );
};
