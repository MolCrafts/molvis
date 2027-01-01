import {
  Divider,
  Field,
  Input,
  Label,
  makeStyles,
  Select,
  Switch,
  tokens,
} from "@fluentui/react-components";
import {
  type ColorByPropertyModifier as CoreModifier,
  listContinuousColorMaps,
  type Molvis,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { ColorScaleLegend } from "@/components/scientific/ColorScaleLegend";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { modifierFieldGrid } from "./modifier-field-grid";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalL },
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

  content3: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  row2: {
    display: "flex",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
  },
  label2: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  text3: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
    fontFamily: tokens.fontFamilyMonospace,
  },
  grid: {
    ...modifierFieldGrid,
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: tokens.spacingHorizontalS,
  },
  input: {
    height: "24px",
    paddingInline: tokens.spacingHorizontalS,
  },
  label3: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
});

interface Props {
  modifier: CoreModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Recoloring the structure…",
  success: "Structure colors updated",
  error: "Could not apply property colors",
};

export const ColorByPropertyModifier: React.FC<Props> = ({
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

  // Populate UI-facing metadata from the current frame
  const frame = app?.system?.frame ?? null;
  if (frame) {
    modifier.inspect(frame);
  }

  const triggerUpdate = () => {
    applyPipeline({ fullRebuild: true });
  };

  const columns = modifier.availableColumns;
  const isNumeric =
    modifier.columnName &&
    columns.some(
      (c) =>
        c.name === modifier.columnName &&
        (c.dtype === "f32" ||
          c.dtype === "f64" ||
          c.dtype === "i32" ||
          c.dtype === "u64" ||
          c.dtype === "u32" ||
          c.dtype === "u8"),
    );

  const detected = modifier.detectedRange;
  const hasManualRange = modifier.range !== null;

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      {/* Column selector */}
      <Field
        className={styles.content}
        label={{ children: "Column", className: styles.label }}
      >
        <Select
          appearance="underline"
          value={modifier.columnName || "__none__"}
          onChange={(_, { value: v }) => {
            modifier.columnName = v === "__none__" ? "" : v;
            modifier.range = null;
            triggerUpdate();
          }}
          aria-label="Color property column"
          className={styles.select}
        >
          <option value="__none__">(default colors)</option>
          {columns.map((col) => (
            <option key={col.name} value={col.name}>
              {col.name} {col.dtype}
            </option>
          ))}
        </Select>
      </Field>

      {isNumeric && !modifier.categorical && (
        <>
          <Divider />
          <div className={styles.content3}>
            <Field
              className={styles.content}
              label={{ children: "Color map", className: styles.label }}
            >
              <Select
                appearance="underline"
                aria-label="Color map"
                className={styles.select}
                value={modifier.colorMap}
                onChange={(_, { value }) => {
                  modifier.colorMap = value;
                  triggerUpdate();
                }}
              >
                {listContinuousColorMaps().map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </Select>
            </Field>
            <Switch
              label="Reverse color map"
              aria-label="Reverse color map"
              checked={modifier.reverse}
              onChange={(_, { checked }) => {
                modifier.reverse = checked;
                triggerUpdate();
              }}
            />

            <div className={styles.row}>
              <Label className={styles.label}>Range</Label>
              <div className={styles.row2}>
                <Label className={styles.label2}>Auto</Label>
                <Switch
                  aria-label="Use automatic color range"
                  checked={!hasManualRange}
                  onChange={(_, { checked }) => {
                    if (checked) {
                      modifier.range = null;
                    } else {
                      modifier.range = detected ?? { min: 0, max: 1 };
                    }
                    triggerUpdate();
                  }}
                />
              </div>
            </div>

            {detected && (
              <div className={styles.text3}>
                Detected: [{detected.min.toFixed(3)}, {detected.max.toFixed(3)}]
              </div>
            )}

            <ColorScaleLegend
              colorMap={modifier.colorMap}
              reverse={modifier.reverse}
              label={modifier.columnName}
              min={(modifier.range ?? detected)?.min}
              max={(modifier.range ?? detected)?.max}
            />

            {hasManualRange && modifier.range && (
              <div className={styles.grid}>
                <Field
                  className={styles.content}
                  label={{ children: "Min", className: styles.label2 }}
                >
                  <Input
                    appearance="underline"
                    id={`${modifier.id}-color-range-min`}
                    input={{ style: { textAlign: "end" } }}
                    type="number"
                    step="0.1"
                    value={String(modifier.range.min)}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isNaN(v) && modifier.range) {
                        modifier.range = { ...modifier.range, min: v };
                        triggerUpdate();
                      }
                    }}
                    className={styles.input}
                  />
                </Field>
                <Field
                  className={styles.content}
                  label={{ children: "Max", className: styles.label2 }}
                >
                  <Input
                    appearance="underline"
                    id={`${modifier.id}-color-range-max`}
                    input={{ style: { textAlign: "end" } }}
                    type="number"
                    step="0.1"
                    value={String(modifier.range.max)}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      if (!Number.isNaN(v) && modifier.range) {
                        modifier.range = { ...modifier.range, max: v };
                        triggerUpdate();
                      }
                    }}
                    className={styles.input}
                  />
                </Field>
              </div>
            )}
          </div>

          {/* Clamp toggle */}
          <div className={styles.row}>
            <Label
              htmlFor={`${modifier.id}-clamp-color-range`}
              className={styles.label3}
            >
              Clamp out-of-range
            </Label>
            <Switch
              id={`${modifier.id}-clamp-color-range`}
              checked={modifier.clampOutOfRange}
              onChange={(_, { checked }) => {
                modifier.clampOutOfRange = checked === true;
                triggerUpdate();
              }}
            />
          </div>
        </>
      )}
    </fieldset>
  );
};
