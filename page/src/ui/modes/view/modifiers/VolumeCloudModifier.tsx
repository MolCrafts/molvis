import {
  Field,
  Input,
  makeStyles,
  Select,
  Switch,
  tokens,
} from "@fluentui/react-components";

import {
  type VolumeCloudModifier as CoreVolumeCloudModifier,
  gridChannels,
  type Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useEffect, useState } from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { hexToRgb, rgbToHex } from "./color_hex";
import { ScalarSliderRow } from "./ScalarSliderRow";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightRegular,
  },
  select: {
    height: "24px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  content2: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalSNudge },
  },
  label2: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input: { height: "24px", width: "100%", padding: tokens.spacingHorizontalXS },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  label3: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
    flex: "1",
    minWidth: "0px",
  },
});

interface Props {
  modifier: CoreVolumeCloudModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Rebuilding volume cloud…",
  success: "Volume cloud updated",
  error: "Could not rebuild volume cloud",
};

const FALLBACK: [number, number, number] = [0.4, 0.65, 1.0];

/**
 * Every voxel as a point sprite — the whole field rather than one level set,
 * which is why it is its own step and not a mode on the isosurface.
 */
export const VolumeCloudModifier: React.FC<Props> = ({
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
  const [channels, setChannels] = useState<string[]>([]);
  const style = modifier.style;

  useEffect(() => {
    const frame = app?.system.frame;
    setChannels(frame ? gridChannels(frame) : []);
  }, [app]);

  const commit = () => {
    void applyPipeline();
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <Field
        className={styles.content}
        label={{ children: "Channel", className: styles.label }}
      >
        <Select
          appearance="underline"
          value={modifier.channel ?? ""}
          onChange={(_, { value: v }) => {
            modifier.setChannel(v);
            commit();
          }}
          aria-label="Volume cloud channel"
          className={styles.select}
        >
          {channels.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </Select>
      </Field>

      <ScalarSliderRow
        label="Threshold"
        value={style.threshold}
        min={0}
        max={1}
        step={0.01}
        format={(v) => `${Math.round(v * 100)}% of max`}
        onPreview={(threshold) => {
          modifier.setStyle({ threshold });
          onUpdate();
        }}
        onCommit={commit}
      />

      <ScalarSliderRow
        label="Stride"
        value={style.stride}
        min={1}
        max={8}
        step={1}
        showStepMarks
        format={(v) => `every ${v.toFixed(0)}`}
        onPreview={(stride) => {
          modifier.setStyle({ stride });
          onUpdate();
        }}
        onCommit={commit}
      />

      <ScalarSliderRow
        label="Opacity"
        value={style.opacity}
        min={0}
        max={1}
        step={0.05}
        format={(v) => `${Math.round(v * 100)}%`}
        onPreview={(opacity) => {
          modifier.setStyle({ opacity });
          onUpdate();
        }}
        onCommit={commit}
      />

      <Field
        className={styles.content2}
        label={{ children: "Color", className: styles.label2 }}
      >
        <Input
          appearance="underline"
          id={`cloud-color-${modifier.id}`}
          aria-label="Volume cloud color"
          value={rgbToHex(style.color)}
          className={styles.input}
          onChange={(e) => {
            modifier.setStyle({ color: hexToRgb(e.target.value, FALLBACK) });
            commit();
          }}
          input={{ type: "color" }}
        />
      </Field>

      <Field
        className={styles.row}
        label={{ children: "Periodic images", className: styles.label3 }}
      >
        <Switch
          id={`cloud-pbc-${modifier.id}`}
          aria-label="Draw periodic images"
          checked={style.showPbcImages}
          onChange={(_, { checked: showPbcImages }) => {
            modifier.setStyle({ showPbcImages });
            commit();
          }}
        />
      </Field>
    </fieldset>
  );
};
