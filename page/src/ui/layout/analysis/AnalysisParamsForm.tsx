import {
  Input,
  makeStyles,
  Select,
  Switch,
  tokens,
} from "@fluentui/react-components";

import type {
  AnalysisParamSpec,
  AnalysisParamValues,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useId } from "react";

const useStyles = makeStyles({
  column: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalS,
  },
  label: {
    display: "flex",
    minWidth: "0px",
    cursor: "default",
    alignItems: "baseline",
    gap: tokens.spacingHorizontalXS,
  },
  truncated: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  text: {
    flexShrink: "0",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
  },
  column2: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.spacingHorizontalXS,
  },
  select: {
    height: "24px",
    paddingInline: tokens.spacingHorizontalS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input: {
    minWidth: "0px",
    fontVariantNumeric: "tabular-nums",
  },
  text2: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground3,
  },
});

/**
 * Renders a compute's parameters straight from the molrs catalog schema.
 *
 * There is no per-compute form: adding a compute in Rust makes its knobs
 * appear here. Scope (frame range, tracked atoms) is deliberately absent — it
 * lives in the shared scope region.
 */

interface AnalysisParamsFormProps {
  params: AnalysisParamSpec[];
  values: AnalysisParamValues;
  onChange: (next: AnalysisParamValues) => void;
  disabled?: boolean;
}

/**
 * List fields take a short example, not a sentence: a narrow rail clips long
 * placeholders inside a mono input. The rule goes on the caption line below.
 */
const LIST_PLACEHOLDER: Record<string, string> = {
  intList: "1, 2, 3",
  floatList: "1.0, 2.5",
  textList: "C, H, O",
  axis: "0, 10, 100",
};

const LIST_CAPTION: Record<string, string> = {
  intList: "Comma-separated integers",
  floatList: "Comma-separated numbers",
  textList: "Comma-separated names",
  axis: "Min, max, number of bins",
};

export const AnalysisParamsForm: React.FC<AnalysisParamsFormProps> = ({
  params,
  values,
  onChange,
  disabled,
}) => {
  const styles = useStyles();

  if (params.length === 0) {
    return null;
  }

  const set = (key: string, value: number | boolean | string) =>
    onChange({ ...values, [key]: value });

  return (
    <div className={styles.column}>
      {params.map((spec) => (
        <ParamField
          key={spec.key}
          spec={spec}
          value={values[spec.key] ?? spec.default}
          onChange={(value) => set(spec.key, value)}
          disabled={disabled}
        />
      ))}
    </div>
  );
};

function ParamField({
  spec,
  value,
  onChange,
  disabled,
}: {
  spec: AnalysisParamSpec;
  value: number | boolean | string;
  onChange: (next: number | boolean | string) => void;
  disabled?: boolean;
}) {
  const styles = useStyles();

  // Switch and Select render buttons, not native inputs, so bind the label by
  // id instead of wrapping the control in it.
  const controlId = useId();
  const label = (
    <label htmlFor={controlId} className={styles.label}>
      <span className={styles.truncated}>{spec.label}</span>
      {spec.unit && <span className={styles.text}>{spec.unit}</span>}
      {spec.optional && <span className={styles.text}>(optional)</span>}
    </label>
  );

  if (spec.kind === "bool") {
    return (
      <div className={styles.row}>
        {label}
        <Switch
          id={controlId}
          checked={value === true}
          disabled={disabled}
          onChange={(_, { checked }) => onChange(checked)}
        />
      </div>
    );
  }

  if (spec.kind === "select") {
    return (
      <div className={styles.column2}>
        {label}
        <Select
          appearance="underline"
          value={String(value)}
          disabled={disabled}
          onChange={(_, { value }) => onChange(value)}
          id={controlId}
          className={styles.select}
        >
          {(spec.options ?? []).map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </Select>
      </div>
    );
  }

  const numeric = spec.kind === "int" || spec.kind === "float";
  const caption = LIST_CAPTION[spec.kind];
  return (
    <div className={styles.column2}>
      {label}
      <Input
        appearance="underline"
        id={controlId}
        className={styles.input}
        inputMode={numeric ? "decimal" : "text"}
        value={String(value)}
        placeholder={LIST_PLACEHOLDER[spec.kind] ?? String(spec.default)}
        disabled={disabled}
        onChange={(e) => {
          const raw = e.target.value;
          if (!numeric) return onChange(raw);
          const parsed = Number(raw);
          onChange(
            raw.trim() === "" || !Number.isFinite(parsed) ? raw : parsed,
          );
        }}
      />
      {/* Caption line under the control, as Field does for estimates —
          the label row keeps its htmlFor binding, which Field's span
          cannot provide. */}
      {caption ? <span className={styles.text2}>{caption}</span> : null}
    </div>
  );
}
