import { Label, makeStyles, tokens } from "@fluentui/react-components";

import type {
  HideSelectionModifier as CoreHideModifier,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";

const useStyles = makeStyles({
  fieldset: {
    minWidth: "0px",
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalL },
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
  },
  text: {
    fontFamily: tokens.fontFamilyMonospace,
    color: tokens.colorNeutralForeground2,
  },
});

interface ModifierProps {
  modifier: CoreHideModifier;
  app: Molvis | null;
  onUpdate: () => void;
}

/**
 * Property panel for {@link CoreHideModifier}. The modifier removes the atoms
 * selected by the bound selection producer, so the panel only reports the
 * result of the last run — there are no per-modifier parameters to edit.
 */
export const HideSelectionModifier: React.FC<ModifierProps> = ({
  modifier,
  app,
}) => {
  const styles = useStyles();

  const count = app ? modifier.hiddenCount : 0;

  return (
    <fieldset disabled={!app} className={styles.fieldset}>
      <div className={styles.row}>
        <Label>Hidden atoms</Label>
        <span className={styles.text}>{count.toLocaleString()}</span>
      </div>
    </fieldset>
  );
};
