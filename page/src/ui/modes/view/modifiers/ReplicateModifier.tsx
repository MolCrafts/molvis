import {
  Field,
  Input,
  makeStyles,
  Switch,
  tokens,
} from "@fluentui/react-components";
import type {
  ReplicateModifier as CoreReplicate,
  Molvis,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { modifierFieldGrid } from "./modifier-field-grid";

const useStyles = makeStyles({
  fieldset: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
  },
  grid: {
    ...modifierFieldGrid,
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalSNudge,
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input: {
    height: "24px",
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
  },
});

interface Props {
  modifier: CoreReplicate;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Replicating periodic images…",
  success: "Replicate updated",
  error: "Could not replicate",
};

export const ReplicateModifier: React.FC<Props> = ({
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

  const setAxis = (axis: "nx" | "ny" | "nz", raw: string) => {
    const n = Number.parseInt(raw, 10);
    if (!Number.isFinite(n)) return;
    const nx = axis === "nx" ? n : modifier.nx;
    const ny = axis === "ny" ? n : modifier.ny;
    const nz = axis === "nz" ? n : modifier.nz;
    modifier.setCounts(nx, ny, nz);
    onUpdate();
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <div className={styles.grid}>
        {(
          [
            ["nx", modifier.nx],
            ["ny", modifier.ny],
            ["nz", modifier.nz],
          ] as const
        ).map(([key, value]) => (
          <Input
            appearance="underline"
            key={key}
            contentBefore={key.slice(1).toUpperCase()}
            aria-label={key}
            input={{ style: { textAlign: "end" } }}
            type="number"
            min={1}
            max={20}
            step={1}
            className={styles.input}
            value={String(value)}
            onChange={(e) => setAxis(key, e.target.value)}
            onBlur={() => void applyPipeline()}
          />
        ))}
      </div>
      <Field
        className={styles.row}
        label={{ children: "Adjust simulation cell", className: styles.label }}
      >
        <Switch
          checked={modifier.adjustBox}
          onChange={(_, { checked: on }) => {
            modifier.setAdjustBox(on);
            void applyPipeline();
          }}
        />
      </Field>
    </fieldset>
  );
};
