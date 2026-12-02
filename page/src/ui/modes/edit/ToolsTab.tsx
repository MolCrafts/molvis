import { makeStyles, ToggleButton, tokens } from "@fluentui/react-components";

import { EditMode, type Molvis } from "@molcrafts/molvis-stage";

import type React from "react";
import { useEffect, useState } from "react";
import { registerEditElementPicker } from "./element-picker";

const useStyles = makeStyles({
  svg: { width: "16px", height: "16px" },
  row: {
    display: "flex",
    width: "100%",
    alignItems: "center",
    gap: tokens.spacingHorizontalS,
    pointerEvents: "auto",
  },
  row2: {
    display: "flex",
    height: "24px",
    flexShrink: "0",
    alignItems: "center",
  },
  fieldset: {
    marginLeft: "auto",
    display: "flex",
    height: "24px",
    flexShrink: "0",
    alignItems: "center",
    gap: tokens.spacingHorizontalXXS,
  },
  legend: {
    position: "absolute",
    width: "1px",
    height: "1px",
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
  toggleButton: { width: "24px", paddingInline: 0 },
});

registerEditElementPicker();

interface ToolsTabProps {
  app: Molvis | null;
}

const BOND_ORDERS: Array<{ value: 1 | 2 | 3; label: string }> = [
  { value: 1, label: "Single bond" },
  { value: 2, label: "Double bond" },
  { value: 3, label: "Triple bond" },
];

function BondOrderGlyph({ order }: { order: 1 | 2 | 3 }) {
  const styles = useStyles();

  const lines = order === 1 ? [12] : order === 2 ? [9, 15] : [7.5, 12, 16.5];
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeWidth="2"
      className={styles.svg}
    >
      {lines.map((y) => (
        <line key={y} x1="4" y1={y} x2="20" y2={y} />
      ))}
    </svg>
  );
}

/**
 * Freehand draw tools: element picker + a **connected** bond-order segment.
 */
export const ToolsTab: React.FC<ToolsTabProps> = ({ app }) => {
  const styles = useStyles();

  const [activeElement, setActiveElement] = useState<string>("C");
  const [activeBondOrder, setActiveBondOrder] = useState<number>(1);
  const [isEditMode, setIsEditMode] = useState<boolean>(false);

  useEffect(() => {
    if (!app) return;

    const updateState = () => {
      const mode = app.mode;
      if (mode instanceof EditMode) {
        setIsEditMode(true);
        setActiveElement(mode.element);
        setActiveBondOrder(mode.bondOrder);
      } else {
        setIsEditMode(false);
      }
    };

    updateState();

    const onModeChange = () => updateState();

    if (app.events && typeof app.events.on === "function") {
      app.events.on("mode-change", onModeChange);
      app.events.on("edit-tool-change", onModeChange);
    }

    return () => {
      if (app.events && typeof app.events.off === "function") {
        app.events.off("mode-change", onModeChange);
        app.events.off("edit-tool-change", onModeChange);
      }
    };
  }, [app]);

  const updateEditMode = (updates: {
    element?: string;
    bondOrder?: number;
  }) => {
    if (!app) return;

    const mode = app.mode;
    if (mode instanceof EditMode) {
      if (updates.element) {
        mode.element = updates.element;
      }
      if (updates.bondOrder) {
        mode.bondOrder = updates.bondOrder;
      }
    }
  };

  if (!app || !isEditMode) return null;

  return (
    <div className={styles.row} role="toolbar" aria-label="Draw tools">
      <div className={styles.row2}>
        <molvis-element-picker
          compact
          value={activeElement}
          onInput={(event) =>
            updateEditMode({ element: event.currentTarget.value })
          }
        />
      </div>

      {/* Segmented control: three bond orders share one border. */}
      <fieldset className={styles.fieldset}>
        <legend className={styles.legend}>Bond order</legend>
        {BOND_ORDERS.map(({ value, label }) => {
          const active = activeBondOrder === value;
          return (
            <ToggleButton
              key={value}
              checked={active}
              title={label}
              aria-label={label}
              onClick={() => updateEditMode({ bondOrder: value })}
              className={styles.toggleButton}
              appearance="subtle"
              size="small"
            >
              <BondOrderGlyph order={value} />
            </ToggleButton>
          );
        })}
      </fieldset>
    </div>
  );
};
