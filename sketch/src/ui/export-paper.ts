/** The exported image is on white paper in every theme; a checkerboard shows where it is transparent. */
export const exportPaperStyles = `
.molvis-export-preview {
  background-color: white;
}
.molvis-export-preview[data-opaque="false"] {
  background-image: repeating-conic-gradient(
    color-mix(in srgb, white 92%, black) 0% 25%,
    transparent 0% 50%
  );
  background-size: 16px 16px;
}
`;
