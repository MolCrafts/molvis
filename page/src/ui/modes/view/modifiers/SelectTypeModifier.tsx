import {
  Field,
  Input,
  Label,
  makeStyles,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";

import { AtomSpecies } from "@molcrafts/molvis-core";
import type {
  SelectTypeModifier as CoreSelectTypeModifier,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";
import { useMemo } from "react";
import { useApplyPipelineOperation } from "@/hooks/useApplyPipelineOperation";
import { SelectionHighlightColor } from "./SelectionHighlightColor";

const useStyles = makeStyles({
  fieldset: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalM },
  },
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalSNudge },
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  row: { display: "flex", flexWrap: "wrap", gap: tokens.spacingHorizontalXS },
  toggleButton: {
    height: "auto",
    paddingInline: tokens.spacingHorizontalS,
    paddingBlock: tokens.spacingVerticalXXS,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  input: {
    height: "24px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
});

interface Props {
  modifier: CoreSelectTypeModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

const PIPELINE_COPY = {
  running: "Updating type selection…",
  success: "Type selection updated",
  error: "Could not update type selection",
};

function toggleInList(list: readonly string[], value: string): string[] {
  return list.includes(value)
    ? list.filter((x) => x !== value)
    : [...list, value];
}

export const SelectTypeModifier: React.FC<Props> = ({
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

  const frameElements = useMemo(() => {
    const atoms = app?.system?.frame?.has("atoms")
      ? app?.system?.frame.get("atoms")
      : undefined;
    if (!atoms || !new AtomSpecies(atoms).has()) return [] as string[];
    const els = new AtomSpecies(atoms).symbols();
    return [...new Set(els)].sort();
  }, [app, app?.system?.frame]);

  const frameTypes = useMemo(() => {
    const frame = app?.system?.frame;
    if (!frame?.has("atoms")) return [] as string[];
    const atoms = frame.get("atoms");
    if (!atoms.has("type")) return [];
    const dtype = atoms.dtype("type");
    if (dtype === "string") {
      return [...new Set(atoms.copy("type") as string[])].sort();
    }
    if (dtype === "i32" || dtype === "u64" || dtype === "u32") {
      const col = atoms.copy("type") as
        | Int32Array
        | BigUint64Array
        | Uint32Array;
      return [...new Set(Array.from(col, String))].sort(
        (a, b) => Number(a) - Number(b),
      );
    }
    return [];
  }, [app, app?.system?.frame]);

  return (
    <fieldset
      disabled={!app || pipelineRunning}
      aria-busy={pipelineRunning}
      className={styles.fieldset}
    >
      {frameElements.length > 0 && (
        <div className={styles.content}>
          <Label className={styles.label}>Elements in frame</Label>
          <div className={styles.row}>
            {frameElements.map((el) => {
              const on = modifier.elements.includes(el);
              return (
                <ToggleButton
                  key={el}
                  checked={on}
                  className={styles.toggleButton}
                  onClick={() => {
                    modifier.elements = toggleInList(modifier.elements, el);
                    onUpdate();
                    void applyPipeline();
                  }}
                  appearance="subtle"
                  size="small"
                >
                  {el}
                </ToggleButton>
              );
            })}
          </div>
        </div>
      )}

      {frameTypes.length > 0 && (
        <div className={styles.content}>
          <Label className={styles.label}>Types in frame</Label>
          <div className={styles.row}>
            {frameTypes.map((t) => {
              const on = modifier.types.includes(t);
              return (
                <ToggleButton
                  key={t}
                  checked={on}
                  className={styles.toggleButton}
                  onClick={() => {
                    modifier.types = toggleInList(modifier.types, t);
                    onUpdate();
                    void applyPipeline();
                  }}
                  appearance="subtle"
                  size="small"
                >
                  {t}
                </ToggleButton>
              );
            })}
          </div>
        </div>
      )}

      <Field
        className={styles.content}
        label={{
          children: "Elements (comma-separated)",
          className: styles.label,
        }}
      >
        <Input
          appearance="underline"
          id="select-type-elements"
          className={styles.input}
          key={`el-${modifier.elements.join(",")}`}
          defaultValue={modifier.elements.join(",")}
          placeholder="C, H, O"
          onBlur={(e) => {
            const parts = e.target.value
              .split(/[,\s]+/)
              .map((s) => s.trim())
              .filter(Boolean);
            modifier.elements = parts;
            void applyPipeline();
          }}
        />
      </Field>
      <Field
        className={styles.content}
        label={{ children: "Types (comma-separated)", className: styles.label }}
      >
        <Input
          appearance="underline"
          id="select-type-types"
          className={styles.input}
          key={`ty-${modifier.types.join(",")}`}
          defaultValue={modifier.types.join(",")}
          placeholder="1, 2"
          onBlur={(e) => {
            const parts = e.target.value
              .split(/[,\s]+/)
              .map((s) => s.trim())
              .filter(Boolean);
            modifier.types = parts;
            void applyPipeline();
          }}
        />
      </Field>

      <SelectionHighlightColor
        modifier={modifier}
        app={app}
        onUpdate={onUpdate}
      />
    </fieldset>
  );
};
