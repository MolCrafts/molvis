import { Label, makeStyles, tokens } from "@fluentui/react-components";

import type {
  MeshOverlayModifier as Core,
  Molvis,
} from "@molcrafts/molvis-stage";

import type React from "react";

const useStyles = makeStyles({
  content: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalS },
  },
  content2: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  truncated: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
  },
  text: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
    fontVariantNumeric: "tabular-nums",
  },
});

interface Props {
  modifier: Core;
  app: Molvis | null;
  onUpdate: () => void;
}

/**
 * An imported mesh has nothing to configure — its triangles came off disk and
 * its appearance belongs to the `Draw surface` beneath it. What the row is
 * missing without a panel is its identity, so this says which file it is and
 * how big it is, and calls out the one state where it paints nothing: a
 * project restored without the file that carried the geometry.
 */
export const MeshOverlayModifier: React.FC<Props> = ({ modifier }) => {
  const styles = useStyles();

  return (
    <div className={styles.content}>
      <div className={styles.content2}>
        <Label className={styles.label}>Source file</Label>
        <div
          className={styles.truncated}
          title={modifier.sourceName || "unknown"}
        >
          {modifier.sourceName || "unknown"}
        </div>
      </div>
      {modifier.hasMesh ? (
        <div className={styles.text}>
          {modifier.triangleCount.toLocaleString()} triangles · fixed geometry,
          unaffected by playback
        </div>
      ) : (
        <div className={styles.label}>
          Geometry is not saved in a project. Open the file again to paint it.
        </div>
      )}
    </div>
  );
};
