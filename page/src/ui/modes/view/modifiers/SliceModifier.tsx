import {
  Button,
  Input,
  Label,
  makeStyles,
  Slider,
  Switch,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { ArrowCounterclockwiseRegular } from "@fluentui/react-icons";
import type {
  SliceModifier as CoreSliceModifier,
  Molvis,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { modifierFieldGrid } from "./modifier-field-grid";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalL },
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  label: {
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    fontWeight: tokens.fontWeightRegular,
  },
  grid: {
    ...modifierFieldGrid,
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalS,
  },
  content2: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
  },
  label2: {
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
    color: tokens.colorNeutralForeground2,
  },
  input: {
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
  },
  row2: { display: "flex", justifyContent: "space-between" },

  row3: {
    display: "flex",
    gap: tokens.spacingHorizontalS,
    alignItems: "center",
  },
  input2: { minWidth: 0, flex: 1 },
  input3: {
    width: "6rem",

    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
  },
  label3: {
    fontSize: tokens.fontSizeBase300,
    lineHeight: tokens.lineHeightBase300,
  },
  content3: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
    paddingLeft: tokens.spacingHorizontalS,
    marginLeft: tokens.spacingHorizontalXS,
  },
  row4: { display: "flex", gap: tokens.spacingHorizontalS },
});

interface SliceModifierProps {
  modifier: CoreSliceModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Updating the slice…",
  success: "Slice updated",
  error: "Could not update the slice",
};

export const SliceModifier: React.FC<SliceModifierProps> = ({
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

  const triggerUpdate = () => {
    applyPipeline();
  };

  const updateOffset = (value: string) => {
    const numeric = Number(value);
    if (Number.isNaN(numeric)) {
      throw new Error("Slice offset must be a number");
    }
    modifier.offset = numeric;
    triggerUpdate();
  };

  const updateNormal = (idx: number, value: string) => {
    const numeric = Number(value);
    if (Number.isNaN(numeric)) {
      throw new Error("Slice normal component must be a number");
    }
    const newNormal: [number, number, number] = [
      modifier.normal[0],
      modifier.normal[1],
      modifier.normal[2],
    ];
    newNormal[idx] = numeric;
    modifier.normal = newNormal;
    triggerUpdate();
  };

  const handleResetNormal = () => {
    modifier.normal = [1, 0, 0];
    triggerUpdate();
  };

  let minOffset = -100;
  let maxOffset = 100;

  if (modifier.bounds) {
    const { min, max } = modifier.bounds;
    const cx = (min[0] + max[0]) / 2;
    const cy = (min[1] + max[1]) / 2;
    const cz = (min[2] + max[2]) / 2;

    const dx = max[0] - min[0];
    const dy = max[1] - min[1];
    const dz = max[2] - min[2];
    const radius = Math.sqrt(dx * dx + dy * dy + dz * dz) / 2;

    const n = modifier.normal;
    const len = Math.sqrt(n[0] * n[0] + n[1] * n[1] + n[2] * n[2]);
    const nx = len > 1e-6 ? n[0] / len : 1;
    const ny = len > 1e-6 ? n[1] / len : 0;
    const nz = len > 1e-6 ? n[2] / len : 0;

    const centerProj = cx * nx + cy * ny + cz * nz;
    const padding = radius * 0.2;
    minOffset = centerProj - radius - padding;
    maxOffset = centerProj + radius + padding;
  }

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <div className={styles.content}>
        <div className={styles.row}>
          <Label className={styles.label}>Normal vector</Label>
          <Tooltip content="Reset normal vector" relationship="label">
            <Button
              icon={<ArrowCounterclockwiseRegular />}
              onClick={handleResetNormal}
              appearance="subtle"
              size="small"
            />
          </Tooltip>
        </div>
        <div className={styles.grid}>
          {(["X", "Y", "Z"] as const).map((axis, index) => (
            <Input
              appearance="underline"
              key={axis}
              contentBefore={axis}
              aria-label={`Slice normal ${axis}`}
              input={{ style: { textAlign: "end" } }}
              type="number"
              step="0.1"
              value={String(modifier.normal[index])}
              onChange={(_, data) => updateNormal(index, data.value)}
              className={styles.input}
            />
          ))}
        </div>
      </div>

      <div className={styles.content2}>
        <div className={styles.row2}>
          <Label className={styles.label}>Offset</Label>
        </div>
        <div className={styles.row3}>
          <Slider
            aria-label="Slice offset"
            min={minOffset}
            max={maxOffset}
            input={{ step: 0.1 }}
            value={modifier.offset}
            onChange={(_, data) => updateOffset(String(data.value))}
            className={styles.input2}
          />
          <Input
            appearance="underline"
            contentAfter="Å"
            aria-label="Slice offset value"
            input={{ style: { textAlign: "end" } }}
            type="number"
            value={String(modifier.offset)}
            onChange={(e) => updateOffset(e.target.value)}
            className={styles.input3}
          />
        </div>
      </div>

      <div className={styles.row}>
        <Label className={styles.label3}>Slab mode</Label>
        <Switch
          aria-label="Enable slab mode"
          checked={modifier.isSlab}
          onChange={(_, { checked }) => {
            modifier.isSlab = checked === true;
            triggerUpdate();
          }}
        />
      </div>

      {modifier.isSlab && (
        <div className={styles.content3}>
          <Label className={styles.label2}>Thickness</Label>
          <div className={styles.row4}>
            <Input
              appearance="underline"
              contentAfter="Å"
              aria-label="Slab thickness"
              input={{ style: { textAlign: "end" } }}
              type="number"
              min="0.1"
              step="0.5"
              value={String(modifier.slabThickness)}
              onChange={(e) => {
                const numeric = Number(e.target.value);
                if (Number.isNaN(numeric)) {
                  throw new Error("Slice slab thickness must be a number");
                }
                modifier.slabThickness = numeric;
                triggerUpdate();
              }}
              className={styles.input}
            />
          </div>
        </div>
      )}

      <div className={styles.row}>
        <Label className={styles.label3}>Invert selection</Label>
        <Switch
          aria-label="Invert slice selection"
          checked={modifier.invert}
          onChange={(_, { checked }) => {
            modifier.invert = checked === true;
            triggerUpdate();
          }}
        />
      </div>
    </fieldset>
  );
};
