import { themes } from "@molcrafts/molvis-core/theme";

export const MOLVIS_UI_CSS = `
/* Overlay must live inside .molvis-root (position:relative). Host mounts should
   also be positioned; createMolvisDOM enforces that on the container. */
.molvis-root {
  position: relative;
  isolation: isolate;
  overflow: hidden;
}

.molvis-canvas:focus-visible {
  outline: var(--strokeWidthThick) solid var(--colorStrokeFocus2);
  outline-offset: -3px;
}

.molvis-ui-overlay {
  container-type: size;
  position: absolute;
  top: 0;
  left: 0;
  width: 100%;
  height: 100%;
  pointer-events: none;
  z-index: 1000;
  font-family: var(--fontFamilyBase);
  font-size: var(--fontSizeBase300);
  color: var(--colorNeutralForeground1);
}

molvis-bond-mapping-dialog {
  pointer-events: auto;
}

/* The Stage element can also live in a document without the workbench reset.
   The title slot supplies Fluent dialog typography; the body grid supplies spacing. */
:where(molvis-bond-mapping-dialog p, molvis-bond-mapping-dialog h2) {
  margin: 0;
}
:where(molvis-bond-mapping-dialog h2) {
  font: inherit;
}

molvis-context-menu {
  position: absolute;
  pointer-events: auto;
  z-index: 1;
  background: var(--colorNeutralBackground1);
  box-shadow: var(--shadow16);
}

.molvis-panel {
  position: absolute;
  pointer-events: auto;
}
.molvis-mode-panel, .molvis-perf-panel, .molvis-status-panel:not([data-type="error"]) {
  padding: var(--spacingVerticalXS) var(--spacingHorizontalS);
  background: var(--colorNeutralBackground1);
  border-radius: var(--borderRadiusMedium);
}

/* Ink and focus tokens for controls directly on the dark rendering surface.
   The menu lives on the surrounding application's themed surface. */
.molvis-view-panel {
  --colorNeutralForeground2: ${themes.dark.colorNeutralForeground2};
  --colorNeutralForeground2BrandHover: ${themes.dark.colorNeutralForeground2BrandHover};
  --colorNeutralForeground2BrandPressed: ${themes.dark.colorNeutralForeground2BrandPressed};
  --colorStrokeFocus2: ${themes.dark.colorStrokeFocus2};
  top: 0.75rem;
  left: 0.75rem;
}

.molvis-mode-panel {
  top: 0.75rem;
  right: 0.75rem;
}

.molvis-info-panel {
  color: var(--colorNeutralForegroundStaticInverted);
  bottom: 0.75rem;
  box-sizing: border-box;
  max-height: 48%;
  overflow: auto;
  left: 0.75rem;
  font-family: var(--fontFamilyMonospace);
  max-width: min(28rem, calc(100% - 1.5rem));
  white-space: pre-wrap;
  word-break: break-word;
}

.molvis-perf-panel {
  bottom: 0.75rem;
  right: 0.75rem;
  font-family: var(--fontFamilyMonospace);
}

/* Top centre: the corners are view / mode / info / perf, and the bottom
   centre belongs to the trajectory HUD. */
.molvis-status-panel {
  top: 0.75rem;
  left: 50%;
  transform: translateX(-50%);
  max-width: min(32rem, 70%);
  transition: opacity 0.18s ease;
}
/* Only a failure has controls; other messages let the scene take the pointer. */
.molvis-status-panel:not([data-type="error"]) {
  pointer-events: none;
}
.molvis-status-panel__label {
  overflow-wrap: anywhere;
}
.molvis-status-panel fluent-progress-bar[hidden] {
  display: none;
}
.molvis-status-panel[data-type="warning"] {
  color: var(--colorStatusWarningForeground1);
}
`;
