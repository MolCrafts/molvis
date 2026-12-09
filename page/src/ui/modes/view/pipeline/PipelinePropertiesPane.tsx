import {
  createFocusOutlineStyle,
  makeStyles,
  shorthands,
  tokens,
} from "@fluentui/react-components";

import type { Molvis, PipelineEntry } from "@molcrafts/molvis-stage";

import type React from "react";
import { RESIZE_KEYBOARD_STEP_PX } from "@/lib/layout";
import { ModifierProperties } from "../ModifierProperties";
import { StepSeries } from "./StepSeries";

const useStyles = makeStyles({
  hr: {
    position: "relative",
    flexShrink: 0,
    width: "100%",
    height: tokens.strokeWidthThin,
    overflow: "visible",
    "::after": {
      content: '""',
      position: "absolute",
      insetInline: 0,
      top: "50%",
      height: "24px",
      transform: "translateY(-50%)",
    },
    cursor: "row-resize",
    margin: 0,
    backgroundColor: tokens.colorNeutralStroke2,
    ...createFocusOutlineStyle(),
    zIndex: "10",
    touchAction: "none",
    ...shorthands.borderStyle("solid"),
    ...shorthands.borderWidth("0px"),
  },
  column: {
    display: "flex",
    minHeight: "0px",
    minWidth: "0px",
    flexShrink: "0",
    flexDirection: "column",
    overflow: "hidden",
    backgroundColor: tokens.colorNeutralBackground1,
  },
  scrollArea: {
    overflow: "auto",
    minHeight: "0px",
    minWidth: "0px",
    flex: "1",
  },
  empty: {
    paddingInline: tokens.spacingHorizontalL,
    color: tokens.colorNeutralForeground2,
  },
  heading: {
    height: "36px",
    display: "flex",
    alignItems: "center",
    fontSize: tokens.fontSizeBase200,
    fontWeight: tokens.fontWeightSemibold,
  },
});

interface PipelinePropertiesPaneProps {
  app: Molvis | null;
  busy: boolean;
  selectedModifier: PipelineEntry | undefined;
  allEntries: readonly PipelineEntry[];
  propertiesHeight: number;
  /** Receives the body element so a drag can paint its height directly. */
  onPropertiesEl: (el: HTMLElement | null) => void;
  propertiesMaxHeight: number;
  isResizing: boolean;
  onResizeStart: (event: React.PointerEvent) => void;
  onResizeBy: (delta: number) => void;
  onUpdate: () => void;
}

export function PipelinePropertiesPane({
  app,
  busy,
  selectedModifier,
  allEntries,
  propertiesHeight,
  onPropertiesEl,
  propertiesMaxHeight,
  isResizing,
  onResizeStart,
  onResizeBy,
  onUpdate,
}: PipelinePropertiesPaneProps) {
  const styles = useStyles();

  // Properties region always occupies space (≥25% of the column); empty is
  // blank chrome, not a collapsed stub.
  return (
    <>
      <hr
        aria-label="Resize modifier properties"
        aria-orientation="horizontal"
        aria-valuemin={0}
        aria-valuemax={Math.round(propertiesMaxHeight)}
        aria-valuenow={Math.round(propertiesHeight)}
        tabIndex={0}
        data-resizing={isResizing ? "true" : undefined}
        className={styles.hr}
        onPointerDown={onResizeStart}
        onKeyDown={(event) => {
          if (event.key === "ArrowUp") {
            event.preventDefault();
            onResizeBy(RESIZE_KEYBOARD_STEP_PX);
          } else if (event.key === "ArrowDown") {
            event.preventDefault();
            onResizeBy(-RESIZE_KEYBOARD_STEP_PX);
          }
        }}
      />

      <fieldset
        disabled={busy}
        ref={onPropertiesEl}
        style={{ height: propertiesHeight }}
        className={styles.column}
      >
        {selectedModifier ? (
          <div className={styles.scrollArea}>
            <ModifierProperties
              modifier={selectedModifier}
              allEntries={allEntries}
              app={app}
              onUpdate={onUpdate}
            />
            {app && <StepSeries app={app} stepId={selectedModifier.id} />}
          </div>
        ) : (
          <div className={styles.empty}>
            <h3 className={styles.heading}>Step</h3>
            <p>None selected</p>
          </div>
        )}
      </fieldset>
    </>
  );
}
