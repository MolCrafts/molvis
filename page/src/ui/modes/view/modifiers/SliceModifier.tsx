import {
  Button,
  Label,
  MessageBar,
  MessageBarBody,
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
import { useEffect, useReducer, useState } from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { NumericSetting } from "@/ui/layout/NumericSetting";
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
  row2: { display: "flex", justifyContent: "space-between" },

  row3: {
    display: "flex",
    gap: tokens.spacingHorizontalS,
    alignItems: "center",
  },
  input2: { minWidth: 0, flex: 1 },
  offsetValue: {
    width: "6rem",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
  },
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

  // Refresh the projected slider range and any missing-cell warning on scrub.
  const [, refresh] = useReducer((version: number) => version + 1, 0);
  useEffect(() => app?.modifierPipeline.on("computed", refresh), [app]);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<number | null>(null);
  const [minOffset, maxOffset] = modifier.offsetRange ?? [-100, 100];
  const indices = modifier.millerIndices;
  const direction = indices ?? modifier.normal;

  const commit = (change: () => void) => {
    try {
      change();
    } catch (reason) {
      if (!(reason instanceof RangeError)) throw reason;
      setError(reason.message);
      return;
    }
    setError(null);
    applyPipeline();
  };

  const setDirection = (next: [number, number, number]) => {
    commit(() => {
      if (indices) modifier.millerIndices = next;
      else modifier.normal = next;
    });
  };

  const updateOffset = (value: number) => {
    setPreview(null);
    if (value !== modifier.offset) {
      commit(() => {
        modifier.offset = value;
      });
    }
  };

  const commitPreview = () => {
    if (preview !== null) updateOffset(preview);
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <div className={styles.content}>
        <div className={styles.row}>
          <Label className={styles.label}>Use Miller indices</Label>
          <Switch
            aria-label="Use Miller indices"
            checked={indices !== null}
            onChange={(_, { checked }) =>
              commit(() => {
                modifier.millerIndices = checked ? [1, 0, 0] : null;
              })
            }
          />
        </div>
        <div className={styles.row}>
          <Label className={styles.label}>
            {indices ? "Miller indices" : "Normal vector"}
          </Label>
          <Tooltip
            content={indices ? "Reset Miller indices" : "Reset normal vector"}
            relationship="label"
          >
            <Button
              icon={<ArrowCounterclockwiseRegular />}
              onClick={() => setDirection([1, 0, 0])}
              appearance="subtle"
              size="small"
            />
          </Tooltip>
        </div>
        <div className={styles.grid}>
          {(indices ? ["h", "k", "l"] : ["X", "Y", "Z"]).map((axis, index) => (
            <NumericSetting
              inline
              key={axis}
              label={indices ? `Miller index ${axis}` : `Slice normal ${axis}`}
              unit={axis}
              value={direction[index]}
              onCommit={(value) => {
                const next: [number, number, number] = [...direction];
                next[index] = value;
                setDirection(next);
              }}
            />
          ))}
        </div>
      </div>

      {(error || modifier.skipReason) && (
        <MessageBar intent={error ? "error" : "warning"}>
          <MessageBarBody>{error ?? modifier.skipReason}</MessageBarBody>
        </MessageBar>
      )}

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
            value={preview ?? modifier.offset}
            onChange={(_, data) => setPreview(data.value)}
            onPointerUp={commitPreview}
            onKeyUp={commitPreview}
            onBlur={commitPreview}
            onPointerCancel={() => setPreview(null)}
            className={styles.input2}
          />
          <div className={styles.offsetValue}>
            <NumericSetting
              inline
              unit="Å"
              label="Slice offset value"
              value={preview ?? modifier.offset}
              onCommit={updateOffset}
            />
          </div>
        </div>
      </div>

      <div className={styles.row}>
        <Label className={styles.label}>Slab mode</Label>
        <Switch
          aria-label="Enable slab mode"
          checked={modifier.isSlab}
          onChange={(_, { checked }) =>
            commit(() => {
              modifier.isSlab = checked;
            })
          }
        />
      </div>

      {modifier.isSlab && (
        <NumericSetting
          label="Slab thickness"
          unit="Å"
          value={modifier.slabThickness}
          onCommit={(value) =>
            commit(() => {
              modifier.slabThickness = value;
            })
          }
        />
      )}

      <div className={styles.row}>
        <Label className={styles.label}>Invert selection</Label>
        <Switch
          aria-label="Invert slice selection"
          checked={modifier.invert}
          onChange={(_, { checked }) =>
            commit(() => {
              modifier.invert = checked;
            })
          }
        />
      </div>
    </fieldset>
  );
};
