import {
  Field,
  Label,
  makeStyles,
  Select,
  tokens,
} from "@fluentui/react-components";
import type {
  DrawRibbonModifier as CoreDrawRibbonModifier,
  Molvis,
  RibbonColorMode,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import type { ModifierPanelSurface } from "@/plugins/types";
import { hexToRgb, rgbToHex } from "./color_hex";
import { ModifierColor } from "./ModifierColor";
import { ScalarSliderRow } from "./ScalarSliderRow";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
    width: "64px",
    flexShrink: "0",
  },
  select: {
    height: "24px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    flex: "1",
    minWidth: "0px",
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalSNudge },
  },
});

interface DrawRibbonModifierProps {
  modifier: CoreDrawRibbonModifier;
  app: Molvis | null;
  onUpdate: () => void;
  surface?: ModifierPanelSurface;
}

const COLOR_MODES: ReadonlyArray<{ value: RibbonColorMode; label: string }> = [
  { value: "chain", label: "By Chain" },
  { value: "ss", label: "Secondary Structure" },
  { value: "spectrum", label: "Spectrum (N→C)" },
  { value: "uniform", label: "Uniform" },
];

const PIPELINE_COPY = {
  running: "Updating the cartoon…",
  success: "Cartoon updated",
  error: "Could not update the cartoon",
};

export const DrawRibbonModifier: React.FC<DrawRibbonModifierProps> = ({
  modifier,
  app,
  onUpdate,
  surface = "full",
}) => {
  const styles = useStyles();

  const { applyPipeline, pipelineRunning } = useApplyPipelineOperation(
    app,
    onUpdate,
    PIPELINE_COPY,
  );
  const showDraw = surface === "full" || surface === "draw";

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      {showDraw && (
        <>
          <Field
            className={styles.row}
            label={{ children: "Coloring", className: styles.label }}
          >
            <Select
              appearance="underline"
              value={modifier.colorMode}
              onChange={(_, { value: v }) => {
                modifier.colorMode = v as RibbonColorMode;
                applyPipeline();
              }}
              aria-label="Cartoon coloring"
              className={styles.select}
            >
              {COLOR_MODES.map((m) => (
                <option key={m.value} value={m.value}>
                  {m.label}
                </option>
              ))}
            </Select>
          </Field>

          {modifier.colorMode === "ss" && (
            <div className={styles.content}>
              {(
                [
                  [
                    "Helix",
                    modifier.helixColor,
                    (v: string) => modifier.setHelixColor(v),
                  ],
                  [
                    "Sheet",
                    modifier.sheetColor,
                    (v: string) => modifier.setSheetColor(v),
                  ],
                  [
                    "Coil",
                    modifier.coilColor,
                    (v: string) => modifier.setCoilColor(v),
                  ],
                ] as const
              ).map(([label, rgb, setHex]) => (
                <div key={label} className={styles.row}>
                  <Label className={styles.label}>{label}</Label>
                  <ModifierColor
                    value={rgbToHex(rgb)}
                    onChange={(hex) => {
                      setHex(hex);
                      applyPipeline();
                    }}
                    label={`${label} color`}
                  />
                </div>
              ))}
            </div>
          )}

          {modifier.colorMode === "uniform" && (
            <div className={styles.row}>
              <Label className={styles.label}>Color</Label>
              <ModifierColor
                value={rgbToHex(modifier.uniformColor)}
                onChange={(hex) => {
                  modifier.setUniformColor(hexToRgb(hex, [0.5, 0.5, 0.5]));
                  applyPipeline();
                }}
                label="Cartoon uniform color"
              />
            </div>
          )}

          <ScalarSliderRow
            label="Width"
            value={modifier.widthScale}
            min={0.25}
            max={3.0}
            step={0.05}
            unit="×"
            onPreview={(v) => {
              modifier.widthScale = v;
              onUpdate();
            }}
            onCommit={(v) => {
              modifier.widthScale = v;
              applyPipeline();
            }}
          />

          <ScalarSliderRow
            label="Smoothness"
            value={modifier.smoothness}
            min={2}
            max={16}
            step={1}
            showStepMarks
            format={(v) => `${v}`}
            onPreview={(v) => {
              modifier.smoothness = v;
              onUpdate();
            }}
            onCommit={(v) => {
              modifier.smoothness = v;
              applyPipeline();
            }}
          />

          <ScalarSliderRow
            label="Opacity"
            value={modifier.opacity}
            min={0}
            max={1}
            step={0.05}
            format={(v) => `${Math.round(v * 100)}%`}
            onPreview={(v) => {
              modifier.opacity = v;
              app?.artist.ribbonRenderer.setOpacity(v);
              onUpdate();
            }}
            onCommit={(v) => {
              modifier.opacity = v;
              app?.artist.ribbonRenderer.setOpacity(v);
              onUpdate();
            }}
          />
        </>
      )}
    </fieldset>
  );
};
