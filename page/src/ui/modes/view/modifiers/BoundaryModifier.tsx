import {
  Field,
  Input,
  MessageBar,
  MessageBarBody,
} from "@fluentui/react-components";
import type {
  BoundaryModifier as CoreBoundary,
  Molvis,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useEffect, useState } from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";

interface Props {
  modifier: CoreBoundary;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Drawing the cell boundary…",
  success: "Boundary updated",
  error: "Could not draw the cell boundary",
};

/** The reach: how far (Å) outside the cell a periodic copy is still drawn. */
export const BoundaryModifier: React.FC<Props> = ({
  modifier,
  app,
  onUpdate,
}) => {
  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    PIPELINE_COPY,
  );
  const [draft, setDraft] = useState(String(modifier.reach));
  // Why the last pass drew no boundary (the frame carried bonds), re-read
  // after every pipeline run.
  const [skipReason, setSkipReason] = useState(modifier.skipReason);
  useEffect(() => {
    if (!app) return;
    const update = () => setSkipReason(modifier.skipReason);
    update();
    return app.modifierPipeline.on("computed", update);
  }, [app, modifier]);
  const value = Number(draft);
  const valid = draft.trim() !== "" && Number.isFinite(value) && value >= 0;

  const commit = () => {
    if (!valid || value === modifier.reach) return;
    modifier.reach = value;
    onUpdate();
    void applyPipeline();
  };

  return (
    <fieldset disabled={!app || pipelineRunning} aria-busy={pipelineRunning}>
      {skipReason && (
        <MessageBar intent="warning">
          <MessageBarBody>{skipReason}</MessageBarBody>
        </MessageBar>
      )}
      <Field
        label="Reach (Å)"
        hint="Copies of atoms within this distance outside the cell are drawn."
        validationState={valid ? "none" : "error"}
        validationMessage={
          valid ? undefined : "Enter a distance of 0 Å or more."
        }
      >
        <Input
          appearance="underline"
          size="small"
          type="number"
          min={0}
          step={0.1}
          value={draft}
          onChange={(_, data) => setDraft(data.value)}
          onBlur={commit}
        />
      </Field>
    </fieldset>
  );
};
