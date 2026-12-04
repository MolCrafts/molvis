import {
  Field,
  Input,
  makeStyles,
  Switch,
  tokens,
} from "@fluentui/react-components";

import type {
  CoordinationPolyhedraModifier as Core,
  Molvis,
  PolyhedraStyle,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import type { ModifierPanelSurface } from "@/plugins/types";
import { NumericSetting } from "@/ui/layout/NumericSetting";
import { ScalarSliderRow } from "./ScalarSliderRow";

const useStyles = makeStyles({
  fieldset: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
  },
  hint: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground3,
    margin: 0,
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input: { height: "24px", width: "100%", padding: tokens.spacingHorizontalXS },
});

interface Props {
  modifier: Core;
  app: Molvis | null;
  onUpdate: () => void;
  surface?: ModifierPanelSurface;
}

const PIPELINE_COPY = {
  running: "Drawing polyhedra…",
  success: "Polyhedra updated",
  error: "Could not draw polyhedra",
};

/**
 * How `Create bonds`' polyhedra look. Which atoms are centres is set on the
 * pair table of `Create bonds` (its Polyhedra column); faces take the
 * central atom's element colour, as in VESTA.
 */
export const CoordinationPolyhedraModifier: React.FC<Props> = ({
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
  const style = modifier.style;
  const commit = (patch: Partial<PolyhedraStyle>) => {
    modifier.setStyle(patch);
    void applyPipeline();
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <p className={styles.hint}>
        Centres come from Create bonds pairs marked Polyhedra.
      </p>
      <ScalarSliderRow
        label="Face opacity"
        value={style.opacity}
        min={0}
        max={1}
        step={0.05}
        onPreview={(opacity) => {
          modifier.setStyle({ opacity });
          onUpdate();
        }}
        onCommit={() => void applyPipeline()}
      />
      <Field
        label={{ children: "Edges", className: styles.label }}
        orientation="horizontal"
      >
        <Switch
          checked={style.showEdges}
          onChange={(_, { checked }) => commit({ showEdges: checked })}
        />
      </Field>
      {style.showEdges && (
        <>
          <NumericSetting
            label="Edge width"
            unit="Å"
            value={style.edgeWidth}
            min={0}
            max={1}
            step={0.01}
            onCommit={(edgeWidth) => commit({ edgeWidth })}
          />
          <Field label={{ children: "Edge color", className: styles.label }}>
            <Input
              appearance="underline"
              className={styles.input}
              value={style.edgeColor}
              onChange={(_, { value }) => commit({ edgeColor: value })}
              input={{ type: "color" }}
            />
          </Field>
        </>
      )}
    </fieldset>
  );
};
