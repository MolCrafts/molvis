import {
  Button,
  Input,
  makeStyles,
  Tooltip,
  tokens,
} from "@fluentui/react-components";
import { ArrowResetRegular } from "@fluentui/react-icons";
import { AtomSpecies } from "@molcrafts/molvis-core";
import type {
  ElementColors,
  ElementColorsPatch,
  Molvis,
} from "@molcrafts/molvis-stage";
import type React from "react";
import { useEffect, useState } from "react";

const useStyles = makeStyles({
  table: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 2fr) auto",
    columnGap: tokens.spacingHorizontalXS,
    rowGap: tokens.spacingVerticalXXS,
    alignItems: "center",
  },
  symbol: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  empty: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground3,
    margin: 0,
  },
});

interface Props {
  app: Molvis;
  overrides: ElementColors;
  /** Apply a patch (`null` drops an override). */
  onChange: (patch: ElementColorsPatch) => void;
}

/** Element symbols of the current frame, sorted. */
function frameElements(app: Molvis): string[] {
  const frame = app.system.frame;
  const atoms = frame?.has("atoms") ? frame.get("atoms") : undefined;
  if (!atoms) return [];
  const species = new AtomSpecies(atoms);
  return species.has() ? [...new Set(species.symbols())].sort() : [];
}

/**
 * VESTA's per-element colour edit: one colour swatch per element of the
 * frame (and per element already overridden), drawn in the colour atoms and
 * their coordination polyhedra get. Reset returns an element to the palette.
 */
export const ElementColorRows: React.FC<Props> = ({
  app,
  overrides,
  onChange,
}) => {
  const styles = useStyles();
  const [elements, setElements] = useState<string[]>(() => frameElements(app));

  useEffect(() => {
    setElements(frameElements(app));
    const refresh = () => setElements(frameElements(app));
    app.events.on("trajectory-change", refresh);
    return () => {
      app.events.off("trajectory-change", refresh);
    };
  }, [app]);

  const symbols = [...new Set([...elements, ...Object.keys(overrides)])].sort();
  if (symbols.length === 0) {
    return <p className={styles.empty}>No elements in the frame</p>;
  }
  return (
    <div className={styles.table}>
      {symbols.map((element) => (
        <ElementColorRow
          key={element}
          element={element}
          color={app.styleManager.getAtomStyle(element).color.slice(0, 7)}
          overridden={element in overrides}
          symbolClass={styles.symbol}
          onChange={onChange}
        />
      ))}
    </div>
  );
};

const ElementColorRow: React.FC<{
  element: string;
  color: string;
  overridden: boolean;
  symbolClass: string;
  onChange: (patch: ElementColorsPatch) => void;
}> = ({ element, color, overridden, symbolClass, onChange }) => (
  <>
    <span className={symbolClass}>{element}</span>
    <Input
      appearance="underline"
      size="small"
      input={{ type: "color" }}
      aria-label={`${element} colour`}
      value={color}
      onChange={(_, { value }) => onChange({ [element]: value })}
    />
    <Tooltip content="Back to the palette colour" relationship="label">
      <Button
        appearance="subtle"
        size="small"
        icon={<ArrowResetRegular />}
        disabled={!overridden}
        onClick={() => onChange({ [element]: null })}
      />
    </Tooltip>
  </>
);
