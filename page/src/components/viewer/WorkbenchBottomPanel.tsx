import {
  makeStyles,
  Tab,
  TabList,
  tokens,
  useId,
} from "@fluentui/react-components";

import type { Molvis } from "@molcrafts/molvis-stage";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import {
  getBottomPanelOpenRequest,
  subscribeBottomPanelHost,
} from "@/plugins/contributions/bottom_panel_host";
import { usePluginBottomPanels } from "@/plugins/hooks";
import type { PluginPanelSpec } from "@/plugins/types";

/** Height of the bottom panels before the user resizes them, in pixels. */
const BOTTOM_PANEL_HEIGHT = 220;

/**
 * Initial height of the bottom slot: the active panel's `defaultSize` (a
 * ratio of the workbench), else a fixed height. The slot caps it at 55%.
 */
export function bottomPanelDefaultSize(
  panel: Pick<PluginPanelSpec, "defaultSize"> | undefined,
): string | number {
  const ratio = panel?.defaultSize;
  if (ratio === undefined || !(ratio > 0 && ratio <= 1)) {
    return BOTTOM_PANEL_HEIGHT;
  }
  return `${Math.round(ratio * 100)}%`;
}

export function useWorkbenchBottomPanel() {
  const panels = usePluginBottomPanels();
  const request = useSyncExternalStore(
    subscribeBottomPanelHost,
    getBottomPanelOpenRequest,
  );
  const [selected, select] = useState<string>();
  const [expanded, setExpanded] = useState<boolean>();
  const [handled, setHandled] = useState(0);
  useEffect(() => {
    if (!request || request.seq === handled) return;
    const match = panels.find(
      (p) => p.id === request.id || p.id.endsWith(`.${request.id}`),
    );
    if (match) {
      select(match.id);
      setExpanded(true);
      setHandled(request.seq);
    }
  }, [request, panels, handled]);
  const active = panels.find((p) => p.id === selected) ?? panels[0];
  const open = !!active && (expanded ?? panels.some((p) => p.defaultOpen));
  return { panels, active, open, select, toggle: () => setExpanded(!open) };
}

const useStyles = makeStyles({
  area: {
    height: "100%",
    display: "flex",
    flexDirection: "column",
    backgroundColor: tokens.colorNeutralBackground1,
  },
  // Small tabs over a rule: the panel's content, not its title, gets the room.
  tabs: {
    flexShrink: 0,
    borderBottom: `${tokens.strokeWidthThin} solid ${tokens.colorNeutralStroke2}`,
  },
  pane: { minHeight: 0, flexGrow: 1, overflow: "auto" },
});
export function WorkbenchBottomPanel({
  app,
  state,
}: {
  app: Molvis | null;
  state: ReturnType<typeof useWorkbenchBottomPanel>;
}) {
  const styles = useStyles();
  const id = useId("bottom");
  return (
    <div className={styles.area}>
      <TabList
        className={styles.tabs}
        size="small"
        aria-label="Bottom panels"
        selectedValue={state.active?.id}
        onTabSelect={(_, { value }) => state.select(String(value))}
      >
        {state.panels.map((p) => (
          <Tab
            key={p.id}
            value={p.id}
            id={`${id}-tab-${p.id}`}
            aria-controls={id + p.id}
          >
            {p.title}
          </Tab>
        ))}
      </TabList>
      {state.panels.map((p) => {
        const Body = p.render;
        return (
          <div
            key={p.id}
            id={id + p.id}
            className={styles.pane}
            role="tabpanel"
            aria-labelledby={`${id}-tab-${p.id}`}
            hidden={p !== state.active}
          >
            <ErrorBoundary name={p.title}>
              <Body app={app} />
            </ErrorBoundary>
          </div>
        );
      })}
    </div>
  );
}
