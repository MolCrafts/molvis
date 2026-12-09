import { Label, makeStyles, Select, tokens } from "@fluentui/react-components";

import type { Modifier, Molvis, PipelineEntry } from "@molcrafts/molvis-stage";

import type React from "react";
import {
  presentPipeline,
  useApplyPipelineOperation,
} from "@/hooks/useApplyPipelineOperation";
import { getAvailableParents, getSelectionLabel } from "./tree_utils";

const useStyles = makeStyles({
  fieldset: {
    marginBottom: tokens.spacingVerticalL,
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
    borderBottomStyle: "solid",
    borderBottomWidth: "1px",
    paddingBottom: tokens.spacingVerticalL,
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  select: {
    width: "100%",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
});

const NONE_VALUE = "__none__";

interface ParentSelectorProps {
  modifier: Modifier;
  allEntries: readonly PipelineEntry[];
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Updating the selection scope…",
  success: "Selection scope updated",
  error: "Could not update the selection scope",
};

export const ParentSelector: React.FC<ParentSelectorProps> = ({
  modifier,
  allEntries,
  app,
  onUpdate,
}) => {
  const styles = useStyles();

  const { runEdit, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    PIPELINE_COPY,
  );
  const parents = getAvailableParents(modifier.id, allEntries);
  const currentValue = modifier.selectionScopeId ?? NONE_VALUE;

  const handleChange = (value: string) => {
    if (!app) return;
    const selectionScopeId = value === NONE_VALUE ? null : value;
    runEdit((app) =>
      app.editPipeline(async (pipeline) => {
        // A refused scope changes nothing and records no step.
        if (!pipeline.setSelectionScope(modifier.id, selectionScopeId)) {
          return false;
        }
        await presentPipeline(app, { fullRebuild: true });
      }),
    );
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <Label
        htmlFor={`${modifier.id}-selection-scope`}
        className={styles.label}
      >
        Selection scope
      </Label>
      <Select
        appearance="underline"
        value={currentValue}
        onChange={(_, { value }) => handleChange(value)}
        id={`${modifier.id}-selection-scope`}
        className={styles.select}
      >
        <option value={NONE_VALUE}>All atoms</option>
        {parents.map((mod) => (
          <option key={mod.id} value={mod.id}>
            {getSelectionLabel(mod)}
          </option>
        ))}
      </Select>
    </fieldset>
  );
};
