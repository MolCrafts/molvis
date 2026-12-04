import { makeStyles, shorthands, tokens } from "@fluentui/react-components";

import { getColorMap } from "@molcrafts/molvis-stage";
import type React from "react";

const useStyles = makeStyles({
  figure: {
    "& > :not(:last-child)": { marginBottom: tokens.spacingVerticalXS },
  },
  content: {
    height: "8px",
    width: "100%",
    borderRadius: tokens.borderRadiusMedium,
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("1px"),
    ...shorthands.borderColor(tokens.colorNeutralStroke2),
  },
  figcaption: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorNeutralForeground2,
  },
  content2: { fontFamily: tokens.fontFamilyBase },
});

export interface ColorScaleLegendProps {
  colorMap: string;
  label: string;
  min?: number;
  max?: number;
}

const SAMPLE_POSITIONS = [0, 0.2, 0.4, 0.6, 0.8, 1] as const;

function formatBound(value: number | undefined): string {
  if (value === undefined || !Number.isFinite(value)) return "auto";
  return Number.parseFloat(value.toPrecision(4)).toString();
}

/**
 * Scientific color-map legend. Its colors come from the core color-map
 * registry, so brand/theme tokens never alter scientific meaning.
 */
export const ColorScaleLegend: React.FC<ColorScaleLegendProps> = ({
  colorMap,
  label,
  min,
  max,
}) => {
  const styles = useStyles();

  const scale = getColorMap(colorMap);
  const gradient = `linear-gradient(to right, ${SAMPLE_POSITIONS.map(
    (position) => {
      const [red, green, blue] = scale.sample(position);
      return `color(srgb-linear ${red} ${green} ${blue}) ${position * 100}%`;
    },
  ).join(", ")})`;
  const minLabel = formatBound(min);
  const maxLabel = formatBound(max);

  return (
    <figure
      className={styles.figure}
      role="img"
      aria-label={`${label}: ${colorMap} scale from ${minLabel} to ${maxLabel}`}
    >
      <div className={styles.content} style={{ backgroundImage: gradient }} />
      <figcaption className={styles.figcaption}>
        <span>{minLabel}</span>
        <span className={styles.content2}>{label}</span>
        <span>{maxLabel}</span>
      </figcaption>
    </figure>
  );
};
