import {
  Divider,
  Field,
  Input,
  Label,
  makeStyles,
  Select,
  Slider,
  tokens,
} from "@fluentui/react-components";

import { AtomSpecies } from "@molcrafts/molvis-core";
import {
  type BondCriterion,
  type BondPairSpec,
  ComputeBondsModifier as CoreComputeBondsModifier,
  type ComputeBondsModifier as CoreModifier,
  type Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useMemo } from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { BondPairRows } from "./BondPairRows";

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
  text: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorStatusDangerForeground1,
  },
  row: { display: "flex", justifyContent: "space-between" },
  text2: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
    fontFamily: tokens.fontFamilyMonospace,
  },
  row2: {
    display: "flex",
    gap: tokens.spacingHorizontalS,
    alignItems: "center",
  },
  input: { height: "24px" },
  input2: {
    width: "64px",
    height: "24px",
    paddingInline: tokens.spacingHorizontalS,
  },
  input3: {
    height: "24px",
    paddingInline: tokens.spacingHorizontalS,
  },
  label2: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
});

interface Props {
  modifier: CoreModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Recomputing bonds…",
  success: "Bonds recomputed",
  error: "Could not recompute bonds",
};

export const ComputeBondsModifier: React.FC<Props> = ({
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
    applyPipeline({ fullRebuild: true });
  };

  const updateNumber = (
    key: "cutoff" | "tolerance" | "minDistance",
    value: string,
  ) => {
    const numeric = Number(value);
    if (Number.isNaN(numeric)) {
      throw new Error(`Create bonds: ${key} must be a number`);
    }
    modifier[key] = numeric;
    triggerUpdate();
  };

  const isCovalent = modifier.criterion === "covalent";
  const isPairs = modifier.criterion === "pairs";

  // Covalent mode needs per-atom element symbols. Disable it (with an
  // explanatory tooltip) when the loaded frame carries only numeric types.
  const frame = app?.system?.frame ?? null;
  const hasElementData = frame
    ? CoreComputeBondsModifier.hasElementData(frame)
    : true;
  const covalentDisabledReason = "No element column — use Fixed distance";
  const frameElements = useMemo(() => {
    const atoms = frame?.has("atoms") ? frame.get("atoms") : undefined;
    if (!atoms || !new AtomSpecies(atoms).has()) return [] as string[];
    return [...new Set(new AtomSpecies(atoms).symbols())].sort();
  }, [frame]);

  const setPairs = (next: BondPairSpec[]) => {
    modifier.pairs = next;
    triggerUpdate();
  };

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      <div className={styles.content}>
        <Label className={styles.label}>Criterion</Label>
        <Select
          appearance="underline"
          value={modifier.criterion}
          onChange={(_, { value: v }) => {
            modifier.criterion = v as BondCriterion;
            triggerUpdate();
          }}
          aria-label="Bond criterion"
          className={styles.select}
        >
          <option
            value="covalent"
            disabled={!hasElementData}
            title={hasElementData ? undefined : covalentDisabledReason}
          >
            Covalent radii
          </option>
          <option value="distance">Fixed distance</option>
          <option
            value="pairs"
            disabled={!hasElementData}
            title={hasElementData ? undefined : covalentDisabledReason}
          >
            Element pairs
          </option>
        </Select>
        {(isCovalent || isPairs) && !hasElementData && (
          <p className={styles.text}>
            No element column — switch to Fixed distance
          </p>
        )}
      </div>

      <Divider />

      {isPairs ? (
        <div className={styles.content}>
          <Label className={styles.label}>Bonded pairs</Label>
          <BondPairRows
            pairs={modifier.pairs}
            elements={frameElements}
            disabled={!app || pipelineRunning}
            onChange={setPairs}
          />
        </div>
      ) : isCovalent ? (
        <div className={styles.content}>
          <div className={styles.row}>
            <Label className={styles.label}>Tolerance</Label>
            <span className={styles.text2}>
              {modifier.tolerance.toFixed(2)}
            </span>
          </div>
          <div className={styles.row2}>
            <Slider
              aria-label="Covalent tolerance"
              min={0.8}
              max={1.6}
              input={{ step: 0.01 }}
              value={modifier.tolerance}
              onChange={(_, data) =>
                updateNumber("tolerance", String(data.value))
              }
              className={styles.input}
            />
            <Input
              appearance="underline"
              aria-label="Covalent tolerance value"
              input={{ style: { textAlign: "end" } }}
              type="number"
              step="0.05"
              value={String(modifier.tolerance)}
              onChange={(e) => updateNumber("tolerance", e.target.value)}
              className={styles.input2}
            />
          </div>
        </div>
      ) : (
        <Field
          className={styles.content}
          label={{ children: "Cutoff", className: styles.label }}
        >
          <Input
            appearance="underline"
            contentAfter="Å"
            aria-label="Bond cutoff in angstroms"
            input={{ style: { textAlign: "end" } }}
            type="number"
            min="0.1"
            step="0.1"
            value={String(modifier.cutoff)}
            onChange={(e) => updateNumber("cutoff", e.target.value)}
            className={styles.input3}
          />
        </Field>
      )}

      {!isPairs && <Divider />}

      {!isPairs && (
        <Field
          className={styles.content}
          label={{ children: "Min distance", className: styles.label2 }}
        >
          <Input
            appearance="underline"
            contentAfter="Å"
            aria-label="Minimum bond distance in angstroms"
            input={{ style: { textAlign: "end" } }}
            type="number"
            min="0"
            step="0.1"
            value={String(modifier.minDistance)}
            onChange={(e) => updateNumber("minDistance", e.target.value)}
            className={styles.input3}
          />
        </Field>
      )}
    </fieldset>
  );
};
