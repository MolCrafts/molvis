import {
  Field,
  Input,
  makeStyles,
  Select,
  tokens,
} from "@fluentui/react-components";

import type {
  DrawSurfaceModifier as CoreDrawSurfaceModifier,
  Molvis,
  SurfaceFinish,
} from "@molcrafts/molvis-stage";

import type React from "react";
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
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalSNudge },
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input: { height: "24px", width: "100%", padding: tokens.spacingHorizontalXS },
  content2: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
  },
  label2: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightRegular,
  },
  select: {
    height: "24px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
});

interface Props {
  modifier: CoreDrawSurfaceModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Repainting surface…",
  success: "Surface updated",
  error: "Could not repaint surface",
};

const FALLBACK: [number, number, number] = [0.4, 0.65, 1.0];

const FINISHES: ReadonlyArray<{ value: SurfaceFinish; label: string }> = [
  { value: "solid", label: "Solid" },
  { value: "mesh", label: "Wireframe" },
  { value: "contour", label: "Contour" },
  { value: "dot", label: "Stipple" },
];

/**
 * Appearance for any computed surface, whatever produced it.
 *
 * Colour and opacity are pushed straight at the renderer rather than through
 * `applyPipeline`, because nothing about them changes the geometry — and the
 * producer above might be a Delaunay tetrahedralisation nobody wants re-run
 * to darken a blue.
 */
export const DrawSurfaceModifier: React.FC<Props> = ({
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
  const repaint = () => {
    app?.artist.surfaceLayer(modifier.id).setColor(modifier.style.color);
    app?.artist.surfaceLayer(modifier.id).setOpacity(modifier.style.opacity);
    onUpdate();
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <Field
        className={styles.content}
        label={{ children: "Color", className: styles.label }}
      >
        <Input
          appearance="underline"
          id={`surface-color-${modifier.id}`}
          aria-label="Surface color"
          value={rgbToHex(style.color)}
          className={styles.input}
          onChange={(e) => {
            modifier.setStyle({ color: hexToRgb(e.target.value, FALLBACK) });
            repaint();
          }}
          input={{ type: "color" }}
        />
      </Field>

      <ScalarSliderRow
        label="Opacity"
        value={style.opacity}
        min={0}
        max={1}
        step={0.05}
        format={(v) => `${Math.round(v * 100)}%`}
        onPreview={(opacity) => {
          modifier.setStyle({ opacity });
          repaint();
        }}
        onCommit={() => undefined}
      />

      <Field
        className={styles.content2}
        label={{ children: "Finish", className: styles.label2 }}
      >
        <Select
          appearance="underline"
          value={style.finish}
          onChange={(_, { value: v }) => {
            modifier.setStyle({ finish: v as SurfaceFinish });
            // The finish is baked into the shader material at build time.
            void applyPipeline();
          }}
          aria-label="Surface finish"
          className={styles.select}
        >
          {FINISHES.map(({ value, label }) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </Select>
      </Field>

      {style.finish === "contour" && (
        <ScalarSliderRow
          label="Contour spacing"
          unit="Å"
          value={style.contourSpacing}
          min={0.05}
          max={3}
          step={0.05}
          onPreview={(contourSpacing) => {
            modifier.setStyle({ contourSpacing });
            onUpdate();
          }}
          onCommit={() => {
            void applyPipeline();
          }}
        />
      )}
    </fieldset>
  );
};
