import {
  Body1Strong,
  Button,
  makeStyles,
  Tab,
  TabList,
  Text,
  Tooltip,
  tokens,
  useId,
} from "@fluentui/react-components";
import { CodeRegular, DismissRegular } from "@fluentui/react-icons";

import type { Molvis } from "@molcrafts/molvis-stage";
import React, { useMemo, useRef, useState } from "react";
import { ErrorBoundary } from "@/components/ErrorBoundary";

import { usePluginModePanels, usePluginModeTabs } from "@/plugins";
import { EditPanel } from "@/ui/modes/edit/EditPanel";
import { ManipulatePanel } from "@/ui/modes/manipulate/ManipulatePanel";
import { MeasurePanel } from "@/ui/modes/measure/MeasurePanel";
import { SelectPanel } from "@/ui/modes/select/SelectPanel";
import { ViewPanel } from "@/ui/modes/view/ViewPanel";
import { builtinModes, type ModeTab } from "./mode-items";

export interface StructureInspectorProps {
  app: Molvis | null;
  currentMode: string;
  onModeChange: (mode: string) => void;
}

const useStyles = makeStyles({
  inspector: {
    display: "flex",
    flexDirection: "column",
    height: "100%",
    minHeight: 0,
    backgroundColor: tokens.colorNeutralBackground1,
  },
  rail: {
    width: "44px",
    flexShrink: 0,
    alignItems: "center",
    paddingBlock: tokens.spacingVerticalXS,
    backgroundColor: tokens.colorNeutralBackground3,
    borderLeft: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
    "& button": { width: "36px", height: "36px", justifyContent: "center" },
  },
  heading: {
    display: "flex",
    height: "36px",
    flexShrink: 0,
    alignItems: "center",
    justifyContent: "space-between",
    paddingInlineStart: tokens.spacingHorizontalL,
    paddingInlineEnd: tokens.spacingHorizontalS,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  panel: {
    display: "flex",
    flexDirection: "column",
    minHeight: 0,
    flex: 1,
    overflow: "hidden",
  },
  scroll: { minHeight: 0, flex: 1, overflowY: "auto" },
});

/**
 * Right-side tool inspector.
 *
 * Mode tabs = built-in modes **plus** plugin modes from
 * `api.modes.register(..., { tab, panel })`. Plugin modes extend the same
 * strip as View/Select/… — not a separate overlay with a Back button.
 */
function useModeItems() {
  const pluginTabs = usePluginModeTabs();

  return useMemo(() => {
    const pluginItems: ModeTab[] = pluginTabs.map((tab) => ({
      value: tab.mode,
      label: tab.label,
      // A plugin may ship no icon; the code glyph marks it as external.
      icon: React.isValidElement(tab.icon) ? tab.icon : <CodeRegular />,
      order: tab.order ?? 100,
    }));
    return [...builtinModes, ...pluginItems].sort((a, b) => a.order - b.order);
  }, [pluginTabs]);
}
export function ModeRail({
  app,
  currentMode,
  onModeChange,
}: StructureInspectorProps) {
  const styles = useStyles();
  const modeItems = useModeItems();
  const hintTarget = useRef<string | null>(null);
  const [visibleHint, setVisibleHint] = useState<string | null>(null);
  return (
    <TabList
      vertical
      aria-label="Viewer modes"
      size="small"
      className={styles.rail}
      selectedValue={currentMode}
      disabled={!app}
      onTabSelect={(_, { value }) => {
        hintTarget.current = null;
        setVisibleHint(null);
        onModeChange(String(value));
      }}
    >
      {modeItems.map((item) => {
        const name = item.shortcut
          ? `${item.label} (${item.shortcut})`
          : item.label;
        return (
          <Tooltip
            key={item.value}
            relationship="label"
            content={name}
            positioning="before"
            visible={visibleHint === item.value}
            onVisibleChange={(_, { visible }) => {
              if (visible && hintTarget.current === item.value)
                setVisibleHint(item.value);
              if (!visible)
                setVisibleHint((current) =>
                  current === item.value ? null : current,
                );
            }}
          >
            <Tab
              value={item.value}
              aria-label={name}
              icon={item.icon}
              onPointerEnter={() => {
                hintTarget.current = item.value;
              }}
              onFocus={() => {
                hintTarget.current = item.value;
              }}
            />
          </Tooltip>
        );
      })}
    </TabList>
  );
}

export function StructureInspector({
  app,
  currentMode,
  onClose,
}: Omit<StructureInspectorProps, "onModeChange"> & { onClose: () => void }) {
  const styles = useStyles();
  const modeItems = useModeItems();
  const active =
    modeItems.find((item) => item.value === currentMode) ?? builtinModes[0];
  const tabValue = active.value;
  const id = useId("mode-heading");
  const handlePointerDown = (event: React.PointerEvent) => {
    const target = event.target as HTMLElement | null;
    if (target?.closest(".molvis-sketch-container")) return;
    event.stopPropagation();
  };

  return (
    <section
      aria-label="Viewer tools"
      className={styles.inspector}
      onPointerDown={handlePointerDown}
    >
      <header className={styles.heading}>
        <Body1Strong id={id}>{active.label}</Body1Strong>
        <Tooltip relationship="label" content="Close panel">
          <Button
            size="small"
            appearance="subtle"
            icon={<DismissRegular />}
            onClick={onClose}
          />
        </Tooltip>
      </header>
      <div role="tabpanel" aria-labelledby={id} className={styles.panel}>
        {tabValue === "view" ? (
          <ViewPanel app={app} />
        ) : tabValue === "select" ? (
          <SelectPanel app={app} />
        ) : tabValue === "edit" ? (
          <div className={styles.scroll}>
            <EditPanel app={app} />
          </div>
        ) : tabValue === "measure" ? (
          <div className={styles.scroll}>
            <MeasurePanel app={app} />
          </div>
        ) : tabValue === "manipulate" ? (
          <div className={styles.scroll}>
            <ManipulatePanel app={app} />
          </div>
        ) : (
          <PluginModePane app={app} mode={tabValue} />
        )}
      </div>
    </section>
  );
}

/** Per-plugin-mode body; keeps hooks valid under a stable component identity. */
function PluginModePane({ app, mode }: { app: Molvis | null; mode: string }) {
  const styles = useStyles();
  const panels = usePluginModePanels(mode);

  if (panels.length === 0) {
    return <Text>No tools for this mode.</Text>;
  }

  return (
    <div className={styles.panel}>
      {panels.map((panel) => {
        const Panel = panel.render;
        return (
          <div key={panel.id} className={styles.panel}>
            {/* Mode tab already names the workbench — no extra section chrome. */}
            <div className={styles.scroll}>
              <ErrorBoundary name={`plugin panel ${panel.id}`}>
                <Panel app={app} />
              </ErrorBoundary>
            </div>
          </div>
        );
      })}
    </div>
  );
}
