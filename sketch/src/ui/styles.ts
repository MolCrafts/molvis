export const composerStyles = `
.molvis-sketch-composer {
  container-type: size;
  flex: 1 1 auto;
  position: relative;
  display: grid;
  grid-template: auto minmax(0, 1fr) auto / auto minmax(0, 1fr);
  width: 100%;
  height: 100%;
  min-height: 0;
  min-width: 0;
  overflow: hidden;
  color: var(--colorNeutralForeground1);
  background: var(--colorNeutralBackground2);
  font-family: var(--fontFamilyBase);
}
.molvis-sketch-composer[data-gui="false"] {
  grid-template: minmax(0, 1fr) / minmax(0, 1fr);
}
.molvis-sketch-composer[data-readonly="true"] {
  grid-template-columns: minmax(0, 1fr);
}
[data-readonly="false"][data-gui="true"].molvis-sketch-composer {
  grid-template: auto auto minmax(0, 1fr) / auto minmax(0, 1fr) auto;
}
.molvis-sketch-composer__common,
.molvis-sketch-composer__assoc {
  display: flex;
  align-items: center;
  gap: var(--spacingHorizontalXS);
  grid-column: 1 / -1;
  min-width: 0;
  white-space: nowrap;
  overflow-x: auto;
  scrollbar-width: thin;
  padding: var(--spacingVerticalXS) var(--spacingHorizontalS);
  /* As tall as the tallest small control a tool shows (the bracket style
     dropdown, 26px), so the row and the drawing below it keep their place
     whichever tool is active. */
  box-sizing: border-box;
  min-height: calc(
    26px + 2 * var(--spacingVerticalXS) + var(--strokeWidthThin)
  );
  background: var(--colorNeutralBackground1);
  border-bottom: var(--strokeWidthThin) solid var(--colorNeutralStroke2);
}
/* A control keeps its width: a narrow board scrolls the row instead of
   squeezing buttons until their labels overlap. */
.molvis-sketch-composer__common > *,
.molvis-sketch-composer__assoc > * {
  flex-shrink: 0;
}
.molvis-sketch-composer__common {
  grid-row: 1;
}
.molvis-sketch-composer__assoc {
  grid-row: 2;
}
.molvis-sketch-composer__actions,
.molvis-sketch-composer__host-commands {
  display: flex;
  align-items: center;
  gap: var(--spacingHorizontalXXS);
}
.molvis-sketch-composer__host-commands {
  margin-inline-start: auto;
}
.molvis-sketch-more {
  order: 2;
}
.molvis-sketch-composer__assoc strong {
  padding-inline-end: var(--spacingHorizontalS);
}
.molvis-sketch-composer__assoc fluent-text-input {
  width: 6.25rem;
}
.molvis-sketch-properties {
  grid-row: 3;
  grid-column: 3;
  box-sizing: border-box;
  width: min(20rem, 36cqw);
  min-width: 0;
  overflow: auto;
  padding: var(--spacingVerticalM) var(--spacingHorizontalM);
  background: var(--colorNeutralBackground2);
  border-inline-start: var(--strokeWidthThin) solid var(--colorNeutralStroke2);
}
.molvis-sketch-properties[hidden] {
  display: none;
}
.molvis-sketch-properties header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}
.molvis-sketch-properties h2 {
  font:
    var(--fontWeightSemibold) var(--fontSizeBase300) / var(--lineHeightBase300)
    var(--fontFamilyBase);
}
.molvis-sketch-properties h3 {
  margin-block: var(--spacingVerticalM) var(--spacingVerticalXS);
  font:
    var(--fontWeightSemibold) var(--fontSizeBase200) / var(--lineHeightBase200)
    var(--fontFamilyBase);
}
.molvis-sketch-properties fluent-field,
.molvis-sketch-properties :is(fluent-dropdown, fluent-textarea, fluent-text-input) {
  box-sizing: border-box;
  inline-size: 100%;
  max-inline-size: 100%;
  min-inline-size: 0;
}
.molvis-sketch-swatch {
  display: inline-block;
  width: 1em;
  height: 1em;
  border: var(--strokeWidthThin) solid var(--colorNeutralStroke2);
}
.molvis-sketch-composer fluent-text-input[inputmode="decimal"]::part(control) {
  text-align: end;
  font-variant-numeric: tabular-nums;
}
.molvis-sketch-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  overflow: hidden;
  clip-path: inset(50%);
}
.molvis-sketch-zoom {
  position: absolute;
  bottom: var(--spacingVerticalM);
  right: var(--spacingHorizontalM);
  display: flex;
  align-items: center;
  gap: var(--spacingHorizontalXS);
  background: var(--colorNeutralBackground1);
  box-shadow: var(--shadow4);
  padding: var(--spacingVerticalXXS);
  border-radius: var(--borderRadiusMedium);
}
.molvis-sketch-zoom output {
  font-variant-numeric: tabular-nums;
}
.molvis-sketch-composer__chem {
  display: flex;
  flex-direction: column;
  min-height: 0;
  overflow-y: auto;
  grid-row: 3;
  grid-column: 1;
  width: 100%;
  box-sizing: border-box;
  padding-inline: var(--spacingHorizontalXS);
  scrollbar-width: none;
  background: var(--colorNeutralBackground1);
  border-inline-end: var(--strokeWidthThin) solid var(--colorNeutralStroke2);
  align-items: center;
}
.molvis-sketch-composer__file-error { position:absolute; inset-inline:var(--spacingHorizontalS); top:var(--spacingVerticalS); width:auto; z-index:1; }
.molvis-sketch-composer__stage {
  position: relative;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
}
.molvis-sketch-composer__stage canvas {
  display: block;
  width: 100%;
  height: 100%;
  touch-action: none;
}
.molvis-sketch-icon {
  display: inline-block;
  width: 20px;
  height: 20px;
  box-sizing: border-box;
  border: 10px solid currentColor;
  mask-size: contain;
}
.molvis-inline-text-editor {
  position: absolute;
  width: min(12rem, 100%);
}
.molvis-sketch-tool-group {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: var(--spacingVerticalXXS);
}
.molvis-sketch-tool-group + .molvis-sketch-tool-group {
  border-block-start: var(--strokeWidthThin) solid var(--colorNeutralStroke2);
  padding-block-start: var(--spacingVerticalXS);
  margin-block-start: var(--spacingVerticalXS);
}
.molvis-variant-tool {
  position: relative;
}
.molvis-variant-tool::after {
  content: "";
  position: absolute;
  pointer-events: none;
  inset-inline-end: var(--spacingHorizontalXXS);
  inset-block-end: var(--spacingVerticalXXS);
  border: var(--strokeWidthThick) solid transparent;
  border-inline-end-color: currentColor;
  border-block-end-color: currentColor;
}
.molvis-tool-variants {
  inset-block-start: anchor(start);
  inset-inline-start: anchor(end);
}
.molvis-color-choice {
  display: inline-flex;
  align-items: center;
}
.molvis-color-popup {
  position: fixed;
  inset: auto;
  margin: 0;
  position-try-fallbacks: flip-inline, flip-block;
  top: anchor(bottom);
  left: anchor(left);
  color: var(--colorNeutralForeground1);
  background: var(--colorNeutralBackground1);
  border: var(--strokeWidthThin) solid var(--colorNeutralStroke2);
  border-radius: var(--borderRadiusMedium);
  box-shadow: var(--shadow16);
  padding: var(--spacingVerticalM) var(--spacingHorizontalM);
}
.molvis-color-popup:popover-open {
  display: grid;
  gap: var(--spacingVerticalS);
}
.molvis-sketch-composer__common fluent-divider {
  height: var(--spacingVerticalL);
}
@container (max-width: 34rem) {
  .molvis-sketch-properties {
    grid-column: 2 / -1;
    justify-self: end;
    width: min(19rem, 80%);
    z-index: 2;
  }
}
.molvis-figure-fields {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: var(--spacingHorizontalM);
}
.molvis-figure-wide {
  grid-column: 1 / -1;
}
.molvis-figure-font {
  display: grid;
  grid-template-columns: minmax(160px, 1fr) minmax(0, 0.65fr);
  column-gap: var(--spacingHorizontalM);
}
.molvis-label-style {
  display: flex;
  align-items: center;
  gap: var(--spacingHorizontalXS);
}
.molvis-label-style .molvis-color-choice {
  margin-inline-start: auto;
}
.molvis-geometry-affix {
  color: var(--colorNeutralForeground2);
  font: var(--fontSizeBase300) / var(--lineHeightBase300) var(--fontFamilyBase);
}
/* A tool option field is named by a visually hidden caption in its label
   slot; out of flow, the label part adds no height to the one-row options
   bar, and the caption still names the field. */
.molvis-tool-option-field::part(label) {
  position: absolute;
}
.molvis-figure-style {
  display: flex;
  align-items: center;
  gap: var(--spacingHorizontalXS);
  flex-wrap: nowrap;
}
.molvis-export-surface {
  height: min(32vh, 20rem);
  display: grid;
  place-items: center;
  background: var(--colorNeutralBackground3);
}
.molvis-export-preview[data-opaque="false"] {
  background-image: repeating-conic-gradient(
    color-mix(in srgb, white 92%, black) 0% 25%,
    transparent 0% 50%
  );
  background-size: 16px 16px;
}
.molvis-export-preview {
  background-color: white;
  position: relative;
  display: grid;
  place-items: center;
  max-width: 100%;
  width: fit-content;
  margin-inline: auto;
}
.molvis-export-preview img {
  display: block;
  height: 100%;
  width: 100%;
}
.molvis-export-crop {
  position: absolute;
  border: var(--strokeWidthThick) solid var(--colorBrandStroke1);
  cursor: move;
  touch-action: none;
  box-sizing: border-box;
}
.molvis-export-crop:focus-visible {
  outline: var(--strokeWidthThick) solid var(--colorStrokeFocus2);
}
`;
