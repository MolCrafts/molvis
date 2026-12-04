import {
  Accordion,
  AccordionHeader,
  AccordionItem,
  AccordionPanel,
  makeStyles,
  mergeClasses,
  Text,
  ToggleButton,
  tokens,
} from "@fluentui/react-components";
import { ModeType, type Molvis } from "@molcrafts/molvis-stage";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { NumericSetting } from "@/ui/layout/NumericSetting";

import { useSelectionSnapshot } from "@/ui/modes/select/useSelectionSnapshot";

const useStyles = makeStyles({
  row: {
    display: "flex",
    height: "100%",
    alignItems: "center",
    justifyContent: "center",
    paddingInline: tokens.spacingHorizontalM,
  },
  column: {
    display: "flex",
    minHeight: "0px",
    flex: "1",
    flexDirection: "column",
  },
  ul: {
    "& > :not(:last-child)": { marginBottom: 0 },
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground2,
  },
  li: {
    display: "flex",
    height: "24px",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.spacingHorizontalS,
  },
  text: {
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorNeutralForeground3,
  },
  row2: { display: "flex", gap: tokens.spacingHorizontalXS },
  grid: {
    display: "grid",
    gridTemplateColumns: "auto 1fr",
    alignItems: "center",
    columnGap: tokens.spacingHorizontalS,
    rowGap: tokens.spacingVerticalXS,
  },
  text2: { color: tokens.colorPaletteRedForeground1 },
  text3: { color: tokens.colorPaletteGreenForeground1 },
  text4: { color: tokens.colorPaletteBlueForeground2 },
  toggleButton: { minWidth: "0px", flex: "1", gap: tokens.spacingHorizontalXS },
  kbd: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    color: tokens.colorNeutralForeground3,
  },
  label: {
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    fontWeight: tokens.fontWeightMedium,
    fontVariantNumeric: "tabular-nums",
  },
});

interface ManipulatePanelProps {
  app: Molvis | null;
}

type ManipulateTool = "move" | "rotate";

interface ManipulateModeApi {
  type: ModeType.Manipulate;
  getTool: () => ManipulateTool;
  setTool: (tool: ManipulateTool) => void;
  getEulerDegrees: () => { x: number; y: number; z: number };
  setEulerDegrees: (x: number, y: number, z: number) => void;
  getCentroid: () => { x: number; y: number; z: number } | null;
}

function isManipulateMode(mode: unknown): mode is ManipulateModeApi {
  if (!mode || typeof mode !== "object") return false;
  const m = mode as Partial<ManipulateModeApi>;
  return (
    m.type === ModeType.Manipulate &&
    typeof m.getTool === "function" &&
    typeof m.setTool === "function" &&
    typeof m.getEulerDegrees === "function" &&
    typeof m.setEulerDegrees === "function"
  );
}

/**
 * Manipulate mode inspector: tool + Euler XYZ. No tutorial copy.
 */
export const ManipulatePanel: React.FC<ManipulatePanelProps> = ({ app }) => {
  const styles = useStyles();

  const snap = useSelectionSnapshot(app);
  const [isManipulate, setIsManipulate] = useState(false);
  const [tool, setTool] = useState<ManipulateTool>("rotate");
  const [euler, setEuler] = useState({ x: 0, y: 0, z: 0 });
  const [centroid, setCentroid] = useState<{
    x: number;
    y: number;
    z: number;
  } | null>(null);

  const refreshFromMode = useCallback(() => {
    if (!app || !isManipulateMode(app.mode)) {
      setIsManipulate(false);
      return;
    }
    setIsManipulate(true);
    setTool(app.mode.getTool());
    setEuler(app.mode.getEulerDegrees());
    setCentroid(app.mode.getCentroid());
  }, [app]);

  useEffect(() => {
    if (!app) {
      setIsManipulate(false);
      return;
    }
    refreshFromMode();
    const onMode = () => refreshFromMode();
    const unsubscribe = app.world.selectionManager.on(
      "selection-change",
      onMode,
    );
    app.events.on("mode-change", onMode);
    // info-text-change is emitted on tool/drag/selection updates from mode.
    app.events.on("info-text-change", onMode);
    return () => {
      unsubscribe();
      app.events.off("mode-change", onMode);
      app.events.off("info-text-change", onMode);
    };
  }, [app, refreshFromMode]);

  const applyTool = (next: ManipulateTool) => {
    if (!app || !isManipulateMode(app.mode)) return;
    app.mode.setTool(next);
    setTool(next);
  };

  const applyEuler = (axis: "x" | "y" | "z", value: number) => {
    if (!app || !isManipulateMode(app.mode)) return;
    const next = { ...euler, [axis]: value };
    app.mode.setEulerDegrees(next.x, next.y, next.z);
    setEuler(app.mode.getEulerDegrees());
  };

  if (!app || !isManipulate) {
    return (
      <div className={styles.row}>
        <div>
          <Text weight="semibold">Inactive</Text>
        </div>
      </div>
    );
  }

  const hasSelection = snap.atomCount > 0 || snap.bondCount > 0;
  const selectionLabel = [
    `${snap.atomCount} atom${snap.atomCount === 1 ? "" : "s"}`,
    snap.bondCount > 0
      ? `${snap.bondCount} bond${snap.bondCount === 1 ? "" : "s"}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <section className={styles.column} aria-label="Manipulate tools">
      <Accordion collapsible defaultOpenItems={["section"]}>
        <AccordionItem value="section">
          <AccordionHeader size="small">Selection</AccordionHeader>
          <AccordionPanel>
            <ul className={styles.ul}>
              <li className={styles.li}>
                <span>Atoms</span>
                <span className={styles.text}>{selectionLabel}</span>
              </li>
              {centroid ? (
                <li className={styles.li}>
                  <span>Pivot</span>
                  <span className={styles.text}>
                    {centroid.x.toFixed(2)}, {centroid.y.toFixed(2)},{" "}
                    {centroid.z.toFixed(2)}
                  </span>
                </li>
              ) : null}
            </ul>
          </AccordionPanel>
        </AccordionItem>
      </Accordion>

      <Accordion collapsible defaultOpenItems={["section"]}>
        <AccordionItem value="section">
          <AccordionHeader size="small">Tool</AccordionHeader>
          <AccordionPanel>
            <div className={styles.row2}>
              <ToggleButton
                className={styles.toggleButton}
                checked={tool === "move"}
                aria-keyshortcuts="G"
                onClick={() => applyTool("move")}
                size="small"
              >
                Move <kbd className={styles.kbd}>G</kbd>
              </ToggleButton>
              <ToggleButton
                className={styles.toggleButton}
                checked={tool === "rotate"}
                aria-keyshortcuts="R"
                onClick={() => applyTool("rotate")}
                size="small"
              >
                Rotate <kbd className={styles.kbd}>R</kbd>
              </ToggleButton>
            </div>
          </AccordionPanel>
        </AccordionItem>
      </Accordion>

      <Accordion collapsible defaultOpenItems={["section"]}>
        <AccordionItem value="section">
          <AccordionHeader size="small">Rotation</AccordionHeader>
          <AccordionPanel>
            {!hasSelection ? (
              <div>
                <Text weight="semibold">No selection</Text>
              </div>
            ) : (
              <div className={styles.grid}>
                <AxisLabel axis="X" color={styles.text2} />
                <NumericSetting
                  value={Number(euler.x.toFixed(2))}
                  step={1}
                  disabled={!hasSelection}
                  label="Euler X degrees"
                  onCommit={(v) => applyEuler("x", v)}
                />
                <AxisLabel axis="Y" color={styles.text3} />
                <NumericSetting
                  value={Number(euler.y.toFixed(2))}
                  step={1}
                  disabled={!hasSelection}
                  label="Euler Y degrees"
                  onCommit={(v) => applyEuler("y", v)}
                />
                <AxisLabel axis="Z" color={styles.text4} />
                <NumericSetting
                  value={Number(euler.z.toFixed(2))}
                  step={1}
                  disabled={!hasSelection}
                  label="Euler Z degrees"
                  onCommit={(v) => applyEuler("z", v)}
                />
              </div>
            )}
          </AccordionPanel>
        </AccordionItem>
      </Accordion>
    </section>
  );
};

function AxisLabel({ axis, color }: { axis: string; color: string }) {
  const styles = useStyles();

  return <span className={mergeClasses(styles.label, color)}>{axis}</span>;
}
