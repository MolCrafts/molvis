import { Field, makeStyles, Switch, tokens } from "@fluentui/react-components";

import type {
  UnwrapTrajectoriesModifier as CoreUnwrap,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";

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
  modifier: CoreUnwrap;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Unwrapping trajectory…",
  success: "Unwrap updated",
  error: "Could not unwrap",
};

export const UnwrapTrajectoriesModifier: React.FC<Props> = ({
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

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <Field
        className={styles.row}
        label={{
          children: "Keep bonded atoms together",
          className: styles.label,
        }}
      >
        <Switch
          checked={modifier.moleculeAware}
          onChange={(_, { checked: on }) => {
            modifier.setMoleculeAware(on);
            modifier.resetState();
            void applyPipeline();
          }}
        />
      </Field>
    </fieldset>
  );
};
