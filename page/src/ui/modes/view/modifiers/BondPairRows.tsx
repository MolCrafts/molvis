import {
  Button,
  Checkbox,
  makeStyles,
  Select,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { AddRegular, DeleteRegular } from "@fluentui/react-icons";
import type { BondPairSpec } from "@molcrafts/molvis-stage";
import type React from "react";
import { Fragment } from "react";
import { NumericSetting } from "@/ui/layout/NumericSetting";

const useStyles = makeStyles({
  table: {
    display: "grid",
    gridTemplateColumns:
      "minmax(0, 1fr) minmax(0, 1fr) minmax(0, 1.2fr) minmax(0, 1.2fr) auto auto",
    columnGap: tokens.spacingHorizontalXS,
    rowGap: tokens.spacingVerticalXS,
    alignItems: "center",
    "& > *": { minWidth: 0 },
  },
  head: {
    fontSize: tokens.fontSizeBase100,
    lineHeight: tokens.lineHeightBase100,
    color: tokens.colorNeutralForeground3,
  },
  empty: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground3,
    margin: 0,
  },
});

interface Props {
  pairs: readonly BondPairSpec[];
  /** Element symbols the current frame carries, offered for A1 / A2. */
  elements: readonly string[];
  disabled?: boolean;
  /** Called with the whole new list after every committed edit. */
  onChange: (next: BondPairSpec[]) => void;
}

/**
 * VESTA's bond table: one row per "A2 bonded to A1" spec with its length
 * window, and whether A1 atoms get coordination polyhedra.
 */
export const BondPairRows: React.FC<Props> = ({
  pairs,
  elements,
  disabled,
  onChange,
}) => {
  const styles = useStyles();
  const symbols = [
    ...new Set([...elements, ...pairs.flatMap((p) => [p.a1, p.a2])]),
  ].sort();

  const update = (index: number, patch: Partial<BondPairSpec>) =>
    onChange(pairs.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  const remove = (index: number) =>
    onChange(pairs.filter((_, i) => i !== index));
  const add = () =>
    onChange([
      ...pairs,
      {
        a1: symbols[0] ?? "C",
        a2: symbols[1] ?? symbols[0] ?? "C",
        min: 0,
        max: 2.5,
        polyhedra: false,
      },
    ]);

  const elementSelect = (index: number, key: "a1" | "a2", label: string) => (
    <Select
      appearance="underline"
      size="small"
      aria-label={`${label}, row ${index + 1}`}
      value={pairs[index][key]}
      onChange={(_, { value }) => update(index, { [key]: value })}
    >
      {symbols.map((s) => (
        <option key={s} value={s}>
          {s}
        </option>
      ))}
    </Select>
  );

  return (
    <>
      {pairs.length === 0 ? (
        <p className={styles.empty}>No element pairs</p>
      ) : (
        <div className={styles.table}>
          <span className={styles.head}>A1</span>
          <span className={styles.head}>A2</span>
          <span className={styles.head}>Min (Å)</span>
          <span className={styles.head}>Max (Å)</span>
          <span className={styles.head}>Poly.</span>
          <span />
          {pairs.map((pair, index) => (
            // Rows have no identity beyond their position in the list.
            // biome-ignore lint/suspicious/noArrayIndexKey: positional rows
            <Fragment key={index}>
              {elementSelect(index, "a1", "Central element A1")}
              {elementSelect(index, "a2", "Bonded element A2")}
              <NumericSetting
                inline
                label={`Minimum length, row ${index + 1}`}
                disabled={disabled}
                value={pair.min}
                min={0}
                max={pair.max}
                step={0.05}
                onCommit={(min) => update(index, { min })}
              />
              <NumericSetting
                inline
                label={`Maximum length, row ${index + 1}`}
                disabled={disabled}
                value={pair.max}
                min={Math.max(pair.min, 0.01)}
                step={0.05}
                onCommit={(max) => update(index, { max })}
              />
              <Tooltip
                content="Draw coordination polyhedra around A1"
                relationship="description"
              >
                <Checkbox
                  aria-label={`Polyhedra around A1, row ${index + 1}`}
                  checked={pair.polyhedra}
                  onChange={(_, { checked }) =>
                    update(index, { polyhedra: checked === true })
                  }
                />
              </Tooltip>
              <Tooltip content="Remove pair" relationship="label">
                <Button
                  appearance="subtle"
                  size="small"
                  icon={<DeleteRegular />}
                  onClick={() => remove(index)}
                />
              </Tooltip>
            </Fragment>
          ))}
        </div>
      )}
      <Button
        appearance="subtle"
        size="small"
        icon={<AddRegular />}
        onClick={add}
      >
        Add pair
      </Button>
    </>
  );
};
