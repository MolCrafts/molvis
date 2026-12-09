import {
  MessageBar,
  MessageBarBody,
  makeStyles,
  tokens,
} from "@fluentui/react-components";
import {
  type Modifier,
  type Molvis,
  ParamError,
  SetModifierParamsCommand,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useState } from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { SchemaParamField } from "./SchemaParamField";

const useStyles = makeStyles({
  fieldset: {
    border: "none",
    margin: 0,
    padding: 0,
    minWidth: 0,
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
  },
});

interface Props {
  modifier: Modifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Updating…",
  success: "Updated",
  error: "Could not update the pipeline",
};

/**
 * The property panel every modifier gets from its declared schema: one
 * field per parameter. A patch goes through `setParams`, so the panel
 * refuses exactly what a saved project or an RPC call would.
 */
export const SchemaParamsPanel: React.FC<Props> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const styles = useStyles();
  const [problem, setProblem] = useState<string | null>(null);
  const { runEdit, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    PIPELINE_COPY,
  );
  const params = modifier.params();
  const fields = Object.entries(modifier.schema.params);

  // One undo step per edit; a drag of one field merges into one.
  const commit = (key: string, value: unknown) =>
    runEdit(async (app) => {
      // A run superseded by the next edit is not a failure of this one.
      const step = new SetModifierParamsCommand(
        modifier,
        { [key]: value },
        () => app.applyPipeline({ fullRebuild: true }),
      );
      try {
        await app.commandManager.execute(step);
      } catch (error) {
        if (!(error instanceof ParamError)) throw error;
        setProblem(error.problems.join("\n"));
        return;
      }
      setProblem(null);
    });

  if (fields.length === 0) return null;
  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      {fields.map(([key, spec]) => (
        <SchemaParamField
          key={key}
          name={key}
          spec={spec}
          value={params[key]}
          disabled={!app || pipelineRunning}
          onCommit={(value) => commit(key, value)}
        />
      ))}
      {problem && (
        <MessageBar intent="error">
          <MessageBarBody>{problem}</MessageBarBody>
        </MessageBar>
      )}
    </fieldset>
  );
};
