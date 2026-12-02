import {
  Button,
  Field,
  Input,
  makeStyles,
  tokens,
} from "@fluentui/react-components";

import {
  type DisplacementVectorsModifier as Core,
  DISPLACEMENT_X,
  DISPLACEMENT_Y,
  DISPLACEMENT_Z,
  type Molvis,
  nextModifierId,
  VectorFieldModifier,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";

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
  button: {
    height: "24px",
    width: "100%",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
});

interface Props {
  modifier: Core;
  app: Molvis | null;
  onUpdate: () => void;
}

export const DisplacementVectorsModifier: React.FC<Props> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    {
      running: "Computing displacements…",
      success: "Displacements updated",
      error: "Could not compute displacements",
    },
  );

  const addVectorField = () => {
    if (!app) return;
    const existing = app.modifierPipeline
      .modifiers()
      .find(
        (m) =>
          m instanceof VectorFieldModifier && m.config.vxCol === DISPLACEMENT_X,
      );
    if (!existing) {
      const vf = new VectorFieldModifier(nextModifierId("vf-disp"), {
        vxCol: DISPLACEMENT_X,
        vyCol: DISPLACEMENT_Y,
        vzCol: DISPLACEMENT_Z,
        colorMode: "magnitude",
        scale: 1,
      });
      app.modifierPipeline.addModifier(vf);
    }
    void applyPipeline({ fullRebuild: true });
  };

  return (
    <fieldset disabled={!app || pipelineRunning} className={styles.fieldset}>
      <Field
        className={styles.content}
        label={{ children: "Reference frame index", className: styles.label }}
      >
        <Input
          appearance="underline"
          input={{ style: { textAlign: "end" } }}
          type="number"
          min={0}
          step={1}
          className={styles.input}
          value={String(modifier.referenceFrame)}
          onChange={(e) => {
            modifier.setReferenceFrame(Number(e.target.value));
            onUpdate();
          }}
          onBlur={() => void applyPipeline()}
        />
      </Field>
      <Button
        type="button"
        className={styles.button}
        disabled={!app || pipelineRunning}
        onClick={addVectorField}
        appearance="secondary"
        size="small"
      >
        Add Vector field (Displacement.*)
      </Button>
    </fieldset>
  );
};
