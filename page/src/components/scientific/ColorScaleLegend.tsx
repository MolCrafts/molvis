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
  reverse?: boolean;
  label: string;
  min?: number;
  max?: number;
}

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
  reverse = false,
  label,
  min,
  max,
}) => {
  const styles = useStyles();

  // ColorMap.sample interpolates evenly spaced stops in linear RGB.
  const stops = getColorMap(colorMap).colors.map(
    ([red, green, blue]) => `color(srgb-linear ${red} ${green} ${blue})`,
  );
  const direction = reverse ? "left" : "right";
  const gradient = `linear-gradient(to ${direction} in srgb-linear, ${stops.join(", ")})`;
  const minLabel = formatBound(min);
  const maxLabel = formatBound(max);

  return (
    <figure
      className={styles.figure}
      role="img"
      aria-label={`${label}: ${reverse ? "reversed " : ""}${colorMap} scale from ${minLabel} to ${maxLabel}`}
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
