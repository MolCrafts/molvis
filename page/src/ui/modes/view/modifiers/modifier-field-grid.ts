/** Field inputs shrink to their grid track even below the native input's intrinsic width. */
export const modifierFieldGrid = {
  display: "grid",
  "& > *": { minWidth: 0, gridTemplateColumns: "minmax(0, 1fr)" },
} as const;
